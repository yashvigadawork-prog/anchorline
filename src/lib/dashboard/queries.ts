// Read-only queries for the public dashboard. Every function takes the database as an argument so tests can
// pass in-memory Postgres. Only columns that the read-only role may read are selected (see readonly-role.sql);
// llm_calls is the one exception and is wrapped in optional() because it is not granted yet.
import { asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as s from "@/lib/db/schema";
import { istKey } from "./format";

export type RoDb = PgDatabase<PgQueryResultHKT, typeof s>;
const PILOT_TRADES = 20;
const START_EQUITY = 100_000; // shown only when no snapshot exists yet

export const num = (v: unknown): number => (v == null ? 0 : Number(v));

/** Runs a query that may be forbidden or fail; returns null instead of throwing. */
async function optional<T>(f: () => Promise<T>): Promise<T | null> {
  try { return await f(); } catch { return null; }
}

// ---------- snapshots ----------
export type Pos = { symbol: string; qty: number; value: number };
export type Snap = { at: Date; equity: number; cash: number; positionsValue: number; spy: number | null; positions: Pos[] };

function readPositions(raw: unknown): Pos[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((p): Pos[] => {
    const o = (p ?? {}) as Record<string, unknown>;
    const symbol = String(o.symbol ?? o.ticker ?? "");
    const value = num(o.marketValue ?? o.market_value ?? o.value);
    return symbol ? [{ symbol, qty: num(o.qty), value }] : [];
  });
}

export async function getSnapshots(db: RoDb): Promise<Snap[]> {
  const rows = await db.select().from(s.portfolio_snapshots).orderBy(asc(s.portfolio_snapshots.taken_at));
  return rows.map((r) => ({
    at: r.taken_at, equity: num(r.equity), cash: num(r.cash), positionsValue: num(r.positions_value),
    spy: r.spy_price == null ? null : num(r.spy_price), positions: readPositions(r.positions),
  }));
}

// ---------- brakes ----------
export type Brake = { id: number; brake: string; at: Date; resetAt: Date | null; resetBy: string | null };
export async function getBrakes(db: RoDb): Promise<Brake[]> {
  const rows = await db.select({
    id: s.brake_events.id, brake: s.brake_events.brake, at: s.brake_events.at,
    resetAt: s.brake_events.reset_at, resetBy: s.brake_events.reset_by,
  }).from(s.brake_events).orderBy(desc(s.brake_events.at));
  return rows;
}

export const BRAKE_MEANING: Record<string, string> = {
  halt: "The system stopped itself from opening new trades",
  order_breaker: "Too many order problems in a row, so new orders were stopped",
  spend_cap: "The spending limit for AI or data tools was reached",
  auditor: "The auditor found a rule breach",
  other: "A safety check stopped new trades",
};

// ---------- costs ----------
export type CostDay = {
  date: string; aiCost: number | null; tokensIn: number | null; tokensOut: number | null;
  tools: { provider: string; calls: number; cost: number }[]; toolCost: number; total: number;
  closedTrades: number; costPerTrade: number | null; equityChange: number | null; afterCosts: number | null;
};
export type Costs = { days: CostDay[]; total: number; aiAvailable: boolean };

export async function getCosts(db: RoDb, snaps: Snap[]): Promise<Costs> {
  const usage = await db.select().from(s.api_usage).orderBy(asc(s.api_usage.date));
  const llm = await optional(() => db.select({
    at: s.llm_calls.at, cost: s.llm_calls.cost_usd, tin: s.llm_calls.tokens_in, tout: s.llm_calls.tokens_out,
  }).from(s.llm_calls));
  // AI calls made before the first job run are development tests (evals), not pilot running costs.
  const [first] = await db.select({ at: s.job_runs.started_at }).from(s.job_runs).orderBy(asc(s.job_runs.started_at)).limit(1);
  const closed = await db.select({ exitAt: s.trades.exit_at }).from(s.trades).where(eq(s.trades.status, "closed"));

  const days = new Map<string, CostDay>();
  const day = (date: string): CostDay => {
    let d = days.get(date);
    if (!d) {
      d = { date, aiCost: llm ? 0 : null, tokensIn: llm ? 0 : null, tokensOut: llm ? 0 : null, tools: [], toolCost: 0, total: 0,
        closedTrades: 0, costPerTrade: null, equityChange: null, afterCosts: null };
      days.set(date, d);
    }
    return d;
  };
  for (const u of usage) {
    const d = day(u.date);
    d.tools.push({ provider: u.provider, calls: u.calls, cost: num(u.est_cost_usd) });
    d.toolCost += num(u.est_cost_usd);
  }
  for (const c of llm ?? []) {
    if (!first || c.at < first.at) continue;
    const d = day(istKey(c.at));
    d.aiCost = (d.aiCost ?? 0) + num(c.cost);
    d.tokensIn = (d.tokensIn ?? 0) + c.tin;
    d.tokensOut = (d.tokensOut ?? 0) + c.tout;
  }
  for (const c of closed) if (c.exitAt) day(istKey(c.exitAt)).closedTrades += 1;

  // equity change per day = last snapshot of the day minus the last snapshot before it (or the first one).
  const lastOfDay = new Map<string, number>();
  for (const sn of snaps) lastOfDay.set(istKey(sn.at), sn.equity);
  const keys = [...lastOfDay.keys()].sort();
  const sorted = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
  for (const d of sorted) {
    d.total = (d.aiCost ?? 0) + d.toolCost;
    d.costPerTrade = d.closedTrades > 0 ? d.total / d.closedTrades : null;
    const i = keys.indexOf(d.date);
    if (i >= 0) {
      const prev = i > 0 ? lastOfDay.get(keys[i - 1]) : snaps[0]?.equity;
      if (prev != null) { d.equityChange = lastOfDay.get(d.date)! - prev; d.afterCosts = d.equityChange - d.total; }
    }
  }
  return { days: sorted, total: sorted.reduce((a, d) => a + d.total, 0), aiAvailable: llm !== null };
}

// ---------- trades ----------
export type TradeOrder = { alpacaId: string | null; side: string; qty: number; type: string; status: string; filledQty: number; avgPrice: number | null; filledAt: Date | null; purpose: string | null };
export type TradeRow = {
  id: number; code: string; ticker: string; company: string | null; status: string; tier: string | null;
  entryAt: Date | null; entryQty: number | null; entryPrice: number | null;
  exitAt: Date | null; exitPrice: number | null; exitReasonCode: string | null; exitReasonText: string | null;
  pnlUsd: number | null; pnlPct: number | null; marketMovePct: number | null;
  entryReason: string | null; stopPrice: number | null; exitDeadline: string | null; trustUsed: number | null;
  riskChecks: string[]; eventSummary: string | null; primaryEventId: number | null;
  news: { title: string; publisher: string | null; publishedAt: Date | null; url: string; urlStatus: number | null; source: string } | null;
  orders: TradeOrder[]; model: string | null; promptVersion: string | null;
};

/** The risk_snapshot json has no fixed shape yet, so read it defensively into a list of plain lines. */
export function riskChecks(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((x) => (typeof x === "string" ? x : x && typeof x === "object" ? String((x as Record<string, unknown>).name ?? (x as Record<string, unknown>).rule ?? JSON.stringify(x)) : String(x)));
  }
  if (raw && typeof raw === "object") {
    return Object.entries(raw as Record<string, unknown>).map(([k, v]) => {
      const o = v && typeof v === "object" ? (v as Record<string, unknown>) : null;
      if (v === true || (o && o.passed === true)) return `${k}: passed`;
      if (v === false || (o && o.passed === false)) return `${k}: not passed`;
      return `${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`;
    });
  }
  return [];
}

export async function getTrades(db: RoDb): Promise<TradeRow[]> {
  const t = s.trades;
  const rows = await db.select().from(t).orderBy(desc(t.created_at));
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const eventIds = rows.flatMap((r) => (r.primary_event_id ? [r.primary_event_id] : []));
  const tickers = [...new Set(rows.map((r) => r.ticker))];
  const callIds = rows.flatMap((r) => (r.decision_call_id ? [r.decision_call_id] : []));

  const [profiles, evs, ords, calls] = await Promise.all([
    db.select({ ticker: s.ticker_profiles.ticker, name: s.ticker_profiles.name }).from(s.ticker_profiles).where(inArray(s.ticker_profiles.ticker, tickers)),
    eventIds.length === 0 ? [] : db.select({
      id: s.events.id, summary: s.events.summary, title: s.news_items.title, publisher: s.news_items.publisher,
      publishedAt: s.news_items.published_at, url: s.news_items.url, urlStatus: s.news_items.url_status, source: s.sources.name,
    }).from(s.events).innerJoin(s.news_items, eq(s.news_items.id, s.events.news_item_id))
      .innerJoin(s.sources, eq(s.sources.id, s.news_items.source_id)).where(inArray(s.events.id, eventIds)),
    db.select({
      tradeId: s.orders.trade_id, alpacaId: s.orders.alpaca_order_id, side: s.orders.side, qty: s.orders.qty, type: s.orders.type,
      status: s.orders.status, filledQty: s.orders.filled_qty, avg: s.orders.filled_avg_price, filledAt: s.orders.filled_at, purpose: s.orders.purpose,
    }).from(s.orders).where(inArray(s.orders.trade_id, ids)).orderBy(asc(s.orders.id)),
    callIds.length === 0 ? [] : (optional(() => db.select({ id: s.llm_calls.id, model: s.llm_calls.model, pv: s.llm_calls.prompt_version })
      .from(s.llm_calls).where(inArray(s.llm_calls.id, callIds))).then((x) => x ?? [])),
  ]);
  const name = new Map(profiles.map((p) => [p.ticker, p.name]));
  const ev = new Map(evs.map((e) => [e.id, e]));
  const call = new Map(calls.map((c) => [c.id, c]));

  return rows.map((r): TradeRow => {
    const e = r.primary_event_id ? ev.get(r.primary_event_id) : undefined;
    const c = r.decision_call_id ? call.get(r.decision_call_id) : undefined;
    return {
      id: r.id, code: r.trade_code, ticker: r.ticker, company: name.get(r.ticker) ?? null, status: r.status, tier: r.conviction_tier,
      entryAt: r.entry_at, entryQty: r.entry_qty, entryPrice: r.entry_price == null ? null : num(r.entry_price),
      exitAt: r.exit_at, exitPrice: r.exit_price == null ? null : num(r.exit_price), exitReasonCode: r.exit_reason_code, exitReasonText: r.exit_reason_text,
      pnlUsd: r.pnl_usd == null ? null : num(r.pnl_usd), pnlPct: r.pnl_pct == null ? null : num(r.pnl_pct),
      marketMovePct: r.market_move_pct == null ? null : num(r.market_move_pct),
      entryReason: r.entry_reason, stopPrice: r.stop_price == null ? null : num(r.stop_price), exitDeadline: r.exit_deadline_date,
      trustUsed: r.trust_used, riskChecks: riskChecks(r.risk_snapshot), eventSummary: e?.summary ?? null, primaryEventId: r.primary_event_id,
      news: e ? { title: e.title, publisher: e.publisher, publishedAt: e.publishedAt, url: e.url, urlStatus: e.urlStatus, source: e.source } : null,
      orders: ords.filter((o) => o.tradeId === r.id).map((o) => ({
        alpacaId: o.alpacaId, side: o.side, qty: o.qty, type: o.type, status: o.status, filledQty: o.filledQty,
        avgPrice: o.avg == null ? null : num(o.avg), filledAt: o.filledAt, purpose: o.purpose,
      })),
      model: c?.model ?? null, promptVersion: c?.pv ?? null,
    };
  });
}

export const isCompleted = (t: Pick<TradeRow, "status" | "exitPrice">) => t.status === "closed" && t.exitPrice != null;
export { PILOT_TRADES, START_EQUITY };

// ---------- skipped, blocked, quiet days ----------
export type Skipped = { id: number; ticker: string; type: string; direction: string; summary: string; at: Date; reason: string };
export async function getSkipped(db: RoDb): Promise<Skipped[]> {
  const evs = await db.select({
    id: s.events.id, ticker: s.events.ticker, type: s.events.event_type, direction: s.events.direction,
    summary: s.events.summary, at: s.events.created_at,
  }).from(s.events).where(sql`${s.events.id} NOT IN (SELECT primary_event_id FROM trades WHERE primary_event_id IS NOT NULL)
    AND ${s.events.id} NOT IN (SELECT unnest(supporting_event_ids) FROM trades)`)
    .orderBy(desc(s.events.created_at)).limit(100);
  const risks = await db.select({ ticker: s.risk_events.ticker, rule: s.risk_events.rule_id, detail: s.risk_events.detail, at: s.risk_events.at })
    .from(s.risk_events).orderBy(desc(s.risk_events.at)).limit(500);
  return evs.map((e) => {
    const r = risks.find((x) => x.ticker === e.ticker && istKey(x.at) === istKey(e.at));
    return { ...e, reason: r ? `${r.rule}${r.detail ? `: ${r.detail}` : ""}` : "Not picked for a trade." };
  });
}

export type Blocked = { at: Date; ticker: string | null; rule: string; detail: string | null; severity: string };
export async function getBlocked(db: RoDb): Promise<Blocked[]> {
  const rows = await db.select({ at: s.risk_events.at, ticker: s.risk_events.ticker, rule: s.risk_events.rule_id, detail: s.risk_events.detail, severity: s.risk_events.severity })
    .from(s.risk_events).orderBy(desc(s.risk_events.at)).limit(100);
  return rows;
}

export type Cycle = { date: string; status: string; candidates: number; approved: number; quietReason: string | null };
export async function getCycles(db: RoDb): Promise<Cycle[]> {
  const rows = await db.select().from(s.cycles).orderBy(desc(s.cycles.trading_date), asc(s.cycles.round)).limit(30);
  const byDate = new Map<string, typeof rows>(); // one line per day: the evening plan and any in-session rounds together
  for (const c of rows) byDate.set(c.trading_date, [...(byDate.get(c.trading_date) ?? []), c]);
  return [...byDate.entries()].slice(0, 10).map(([date, cs]) => {
    const ready = cs.some((c) => c.status === "ready");
    return { date, status: ready ? "ready" : cs[0].status, candidates: cs.reduce((n, c) => n + c.candidates_count, 0), approved: cs.reduce((n, c) => n + c.entries_approved, 0), quietReason: ready ? null : cs[0].quiet_reason };
  });
}

// ---------- trust, rules, emails, confirmations, jobs, families ----------
export async function getTrust(db: RoDb) {
  const sources = await db.select({
    id: s.sources.id, name: s.sources.name, domain: s.sources.domain, tier: s.sources.tier, current: s.sources.current_trust,
    base: s.sources.base_trust, credited: s.sources.n_credited, wins: s.sources.n_wins,
  }).from(s.sources).where(eq(s.sources.excluded, false)).orderBy(asc(s.sources.tier), asc(s.sources.name));
  const history = await db.select({
    sourceId: s.source_trust_history.source_id, at: s.source_trust_history.at, old: s.source_trust_history.old, now: s.source_trust_history.new,
    reason: s.source_trust_history.reason, trade: s.trades.trade_code,
  }).from(s.source_trust_history).leftJoin(s.trades, eq(s.trades.id, s.source_trust_history.trade_id)).orderBy(asc(s.source_trust_history.at));
  return { sources, history };
}

export async function getRules(db: RoDb) {
  const rows = await db.select({
    id: s.rule_versions.id, from: s.rule_versions.effective_from, by: s.rule_versions.created_by, params: s.rule_versions.params,
    custom: s.rule_versions.custom_instructions, note: s.rule_versions.note, mailAt: s.emails.received_at,
    mailDomain: s.emails.from_domain, mailCategory: s.emails.category,
  }).from(s.rule_versions).leftJoin(s.emails, eq(s.emails.id, s.rule_versions.source_email_id)).orderBy(desc(s.rule_versions.effective_from));
  // seed-demo leftovers cannot be deleted (append-only), so they are hidden.
  return rows.filter((r) => !r.note?.startsWith("DEMO"));
}

export async function getEmails(db: RoDb) {
  return db.select({
    id: s.emails.id, at: s.emails.received_at, sentAt: s.emails.sent_at, direction: s.emails.direction, domain: s.emails.from_domain,
    category: s.emails.category, verification: s.emails.verification, action: s.emails.action_taken,
  }).from(s.emails)
    // Public page: other senders would expose a personal inbox; rows before mailbox setup (11 Dec 2026) are test leftovers.
    .where(sql`${s.emails.from_domain} is distinct from 'example.org' AND ${s.emails.category} <> 'other_sender' AND ${s.emails.received_at} >= '2026-12-11T00:00:00Z'`).orderBy(desc(s.emails.received_at)).limit(100);
}

export async function getPending(db: RoDb) {
  const p = s.pending_confirmations; // thread_message_ids is deliberately not selected
  return db.select({
    ref: p.ref_code, kind: p.kind, tier: p.tier, status: p.status, patch: p.patch, risk: p.risk_numbers, rounds: p.rounds,
    reminders: p.reminder_count, lastReminded: p.last_reminded_at, closesAt: p.closes_at, createdAt: p.created_at,
  }).from(p).orderBy(desc(p.created_at)).limit(50);
}

export async function getJobs(db: RoDb) {
  const j = s.job_runs;
  return db.select({ name: j.job_name, date: j.trading_date, slot: j.slot, status: j.status, startedAt: j.started_at, finishedAt: j.finished_at })
    .from(j).orderBy(desc(j.started_at)).limit(100);
}

export type Family = { n: number; label: string; share: number; illustrative: boolean };
export const familyNumber = (label: string): number => Number(label.replace(/\D/g, ""));
export async function getFamilies(db: RoDb): Promise<Family[]> {
  const rows = await db.select().from(s.families);
  return rows.map((f) => ({ n: familyNumber(f.label), label: f.label, share: f.share_pct, illustrative: f.is_illustrative }))
    .filter((f) => f.n >= 1 && f.n <= 14).sort((a, b) => a.n - b.n);
}

export async function getNames(db: RoDb): Promise<Map<string, string>> {
  const rows = await db.select({ t: s.ticker_profiles.ticker, n: s.ticker_profiles.name }).from(s.ticker_profiles);
  return new Map(rows.map((r) => [r.t, r.n]));
}

export const getBrakesActive = (b: Brake[]): Brake[] => b.filter((x) => x.resetAt === null);
