// Decide pipeline, stages 3 to 5 (ARCHITECTURE 14.3): shortlist (score, market data, link check, evidence) and propose
// (Prompt B, Prompt C, code filters). The AI proposes; planEntries (risk engine) decides. Stage results live in cycles.shortlist.
import { and, eq, inArray, lt } from "drizzle-orm";
import type { JobDeps, JobRun } from "@/lib/jobs/context";
import { cycles, events, news_items, risk_events, sources, trades } from "@/lib/db/schema";
import { dbFetchCache, FetchBudget, recordLinkCheck, verifyLink } from "@/lib/news/links";
import { FRESHNESS_OVERLAP_MS } from "@/lib/news/collect";
import { assessEvidence } from "@/lib/news/evidence";
import { roleFor } from "@/lib/news/trust";
import type { ActiveRules } from "@/lib/rules/types";
import { tradingDateNY } from "@/lib/market/calendar";
import type { TradingDay } from "@/lib/market/types";
import { getPrompt } from "@/prompts";
import { hasUrlOrAddress, inventedNumbers } from "@/prompts/checks";
import type { PlannedEntry } from "@/lib/risk/plan";
import { computeQuantScore, pricedInThreshold, scoreThreshold } from "./score";

export const DEEP_CHECK_CAP = 15;
/** Link failures worth a second try in a later round: the site refused or timed out. Never robots, walls, 404 or a page that lacks the company. */
export const RETRY_LINK = /\((http_(403|429|5\d\d)|timeout|network|FETCH_RUN_CAP)\)/;
export const TARGET_TRADES = 20;

export interface ShortCandidate {
  eventId: number; newsItemId: number; ticker: string; company: string; sector: string | null; score: number; trust: number; tier: 1 | 2 | 3 | 4;
  movePct: number | null; price: number; url: string; linkOk: boolean; flags: string[]; maxTier: "A" | "B"; summary: string; keyFacts: string[];
  eventType: string; novelty: string; confirmed: boolean;
}
export interface ShortlistDoc { threshold: number; candidates: ShortCandidate[]; skipped: number; paceNote: string | null }

const log = (deps: JobDeps, cycleId: number, ticker: string, rule: string, detail: string) =>
  deps.db.insert(risk_events).values({ cycle_id: cycleId, ticker, rule_id: rule, detail, severity: "low", at: deps.clock.now() });

function sessionsLeft(calendar: TradingDay[], today: string, end: string): number {
  return calendar.filter((d) => d.date >= today && d.date <= end).length;
}

export async function shortlistStage(run: JobRun, deps: JobDeps, cycleId: number, rules: ActiveRules, calendar: TradingDay[], previousClose: Date, priority: string[] = []): Promise<{ count: number }> {
  const { db, broker, clock } = deps;
  const bullishFrom = (cycleIds: number[]) => db.select({ e: events, n: news_items, s: sources }).from(events)
    .innerJoin(news_items, eq(events.news_item_id, news_items.id)).innerJoin(sources, eq(news_items.source_id, sources.id))
    .where(and(inArray(news_items.cycle_id, cycleIds), eq(events.direction, "bullish"), eq(events.confirmed, true)));
  const evs = await bullishFrom([cycleId]);
  // A later round also gives an earlier same-day candidate a second look when its link failed only for a temporary reason.
  const [thisCycle] = await db.select().from(cycles).where(eq(cycles.id, cycleId));
  if ((thisCycle?.round ?? 1) > 1) {
    const earlier = (await db.select({ id: cycles.id }).from(cycles).where(and(eq(cycles.trading_date, thisCycle.trading_date ?? run.tradingDate), lt(cycles.round, thisCycle.round)))).map((c) => c.id);
    if (earlier.length) {
      const failed = (await db.select({ t: risk_events.ticker, d: risk_events.detail }).from(risk_events).where(and(inArray(risk_events.cycle_id, earlier), eq(risk_events.rule_id, "link")))).filter((r) => RETRY_LINK.test(r.d ?? ""));
      const active = new Set((await db.select({ t: trades.ticker }).from(trades).where(inArray(trades.status, ["planned", "submitted", "open", "closing"]))).map((r) => r.t));
      const retry = new Set(failed.map((r) => r.t).filter((t): t is string => !!t && !active.has(t)));
      const have = new Set(evs.map((x) => x.e.id));
      if (retry.size) evs.push(...(await bullishFrom(earlier)).filter((x) => retry.has(x.e.ticker) && !have.has(x.e.id)));
    }
  }
  const tickers = [...new Set(evs.map((x) => x.e.ticker))];
  const [prices, bars] = tickers.length ? await Promise.all([broker.getLatestPrices(tickers), broker.getDailyBars(tickers, 20)]) : [{}, {}];
  const rows = await db.select({ s: trades.status }).from(trades);
  const completed = rows.filter((r) => r.s === "closed").length;
  const open = rows.filter((r) => ["planned", "submitted", "open", "closing"].includes(r.s)).length;
  const left = sessionsLeft(calendar, run.tradingDate, deps.env.PILOT_END_DATE ?? run.tradingDate);
  const floor = rules.params.min_quality_score ?? null;
  const threshold = scoreThreshold({ completed, open, target: TARGET_TRADES, sessionsLeft: left, floor });
  const scored = evs.filter((x) => x.e.novelty !== "repeat" && roleFor(x.s) === "primary").map((x) => {
    const b = bars[x.e.ticker] ?? [];
    const pubDay = x.n.published_at ? tradingDateNY(x.n.published_at) : run.tradingDate;
    const ref = [...b].reverse().find((k) => k.date < pubDay)?.close;
    const px = prices[x.e.ticker]?.price ?? null;
    const movePct = ref && px ? ((px - ref) / ref) * 100 : null;
    return { ...x, movePct, px, score: computeQuantScore({ materiality: x.e.materiality, surprise: x.e.surprise, confirmed: x.e.confirmed, novelty: x.e.novelty as "new", pricedIn: x.e.priced_in as "low", trust: x.s.current_trust, movePct }), bars: b };
  });
  const pass = scored.filter((x) => x.score > threshold);
  for (const x of scored.filter((y) => y.score <= threshold)) await log(deps, cycleId, x.e.ticker, "quant_score", `score ${x.score.toFixed(1)} not above ${threshold}`);
  pass.sort((a, b) => (priority.includes(b.e.ticker) ? 1 : 0) - (priority.includes(a.e.ticker) ? 1 : 0) || b.score - a.score || b.e.materiality - a.e.materiality || a.e.ticker.localeCompare(b.e.ticker));
  const cache = dbFetchCache(db), budget = new FetchBudget(), robots = new Map();
  const out: ShortCandidate[] = [];
  const seen = new Set<string>();
  for (const x of pass.slice(0, DEEP_CHECK_CAP)) {
    if (clock.now() >= run.deadline) break;
    if (seen.has(x.e.ticker)) continue; // one candidate per ticker: the best-scored event
    const asset = await broker.getAsset(x.e.ticker);
    const link = await verifyLink(x.n.url, { ticker: x.e.ticker, companyName: asset?.name ?? null }, { clock, cache, budget, robots });
    await recordLinkCheck(db, x.n.id, link);
    const ev = assessEvidence({
      event: { isTradeableEvent: true, isConfirmed: x.e.confirmed, primaryTicker: x.e.ticker },
      names: { articleCompany: asset?.name ?? null, assetName: asset?.name ?? null }, // shortcut: the link check already requires the page to name the company
      links: { primary: link, supporting: [] },
      fresh: { publishedAt: x.n.published_at ?? clock.now(), previousClose, overlapMs: FRESHNESS_OVERLAP_MS, alreadyTradedEvent: false },
      tradeable: !!asset && asset.tradable && asset.status === "active", pricedIn: { movePct: x.movePct, thresholdPct: pricedInThreshold(x.bars) },
      earnings: { nextEarningsDate: null }, primaryTrust: x.s.current_trust, rulesAllow: true,
    });
    if (!ev.sufficient) { await log(deps, cycleId, x.e.ticker, ev.stoppedAt ?? "evidence", ev.reason ?? "insufficient evidence"); continue; }
    seen.add(x.e.ticker);
    out.push({ eventId: x.e.id, newsItemId: x.n.id, ticker: x.e.ticker, company: asset?.name ?? x.e.ticker, sector: x.e.sector, score: x.score, trust: x.s.current_trust, tier: x.s.tier as 1,
      movePct: x.movePct, price: x.px ?? 0, url: ev.usedLink?.url ?? x.n.url, linkOk: true, flags: ev.flags, maxTier: ev.maxTier, summary: x.e.summary, keyFacts: x.e.key_facts,
      eventType: x.e.event_type, novelty: x.e.novelty, confirmed: x.e.confirmed });
  }
  const doc: ShortlistDoc = { threshold, candidates: out, skipped: scored.length - out.length, paceNote: threshold < 55 ? `Score line lowered from 55 to ${threshold}` : null };
  await db.update(cycles).set({ shortlist: doc, candidates_count: out.length, updated_at: clock.now() }).where(eq(cycles.id, cycleId));
  return { count: out.length };
}

export interface ProposeResult { entries: PlannedEntry[]; exitReviews: { ticker: string; action: string; reason: string }[]; daySummary: string; aiFailed: boolean }

export async function proposeStage(run: JobRun, deps: JobDeps, cycleId: number, rules: ActiveRules, calendar: TradingDay[]): Promise<ProposeResult> {
  const { db, llm } = deps;
  const [cy] = await db.select().from(cycles).where(eq(cycles.id, cycleId));
  const doc = cy.shortlist as ShortlistDoc | null;
  const cands = doc?.candidates ?? [];
  const none = (aiFailed: boolean, daySummary: string): ProposeResult => ({ entries: [], exitReviews: [], daySummary, aiFailed });
  if (cands.length === 0) return none(false, "No candidate passed the checks today.");
  if (!llm) return none(true, "AI unavailable: no new entries.");
  const held = await db.select().from(trades).where(inArray(trades.status, ["open", "closing"]));
  // a remade plan must not reuse a code from the same day (trade_code is unique)
  const taken = (await db.select({ c: trades.trade_code }).from(trades)).filter((r) => r.c.startsWith(`T${run.tradingDate.replaceAll("-", "")}_`)).length;
  const open = held.length, completed = (await db.select({ s: trades.status }).from(trades)).filter((r) => r.s === "closed").length;
  const p = getPrompt("decision_maker");
  const input = {
    rules: { max_hold_trading_days: rules.params.max_hold_trading_days ?? 3, min_conviction_tier: null, blocked_tickers: rules.params.blocked_tickers, blocked_sectors: rules.params.blocked_sectors, new_entries_paused: rules.params.new_entries_paused },
    custom_instructions: rules.customInstructions,
    pace: { completed, open, target: TARGET_TRADES, sessions_left: sessionsLeft(calendar, run.tradingDate, deps.env.PILOT_END_DATE ?? run.tradingDate) },
    positions: held.map((t) => ({ ticker: t.ticker, days_held: 0, deadline: t.exit_deadline_date ?? "", pnl_pct: 0, entry_summary: (t.entry_reason ?? "").slice(0, 200), new_info: [] })),
    candidates: cands.map((c) => ({ event_id: String(c.eventId), ticker: c.ticker, company: c.company, event_type: c.eventType, direction: "bullish", confirmed: c.confirmed, novelty: c.novelty, source_tier: c.tier, source_trust: c.trust, quant_score: Math.round(c.score), move_since_news_pct: c.movePct === null ? null : Math.round(c.movePct * 100) / 100, flags: c.flags, summary: c.summary, key_facts: c.keyFacts })),
  };
  const r = await llm.generateJson({ stage: "decide", promptName: p.name, promptVersion: p.version, tier: p.tier, system: p.system, input: p.buildInput(input), schema: p.schema, runId: `cycle-${cycleId}`, maxOutputTokens: p.maxOutputTokens });
  if (!r.ok) return none(true, `AI could not decide (${r.reason}): no new entries.`);
  const entries: PlannedEntry[] = [];
  const dateCode = run.tradingDate.replace(/-/g, "");
  const dataText = JSON.stringify(input);
  for (const e of r.data.entries) {
    const c = cands.find((k) => String(k.eventId) === e.event_id);
    if (!c || c.ticker !== e.ticker) continue; // unknown event or ticker: dropped
    const texts = [e.thesis, e.why_not_priced_in, e.exit_plan, ...e.main_risks];
    if (hasUrlOrAddress(e) || inventedNumbers(texts, dataText, [1, 2, 3, 4, 6]).length > 0) continue; // invented facts: dropped
    let compliance: "allowed" | "not_needed" = "not_needed";
    if (rules.customInstructions.length > 0) {
      const cp = getPrompt("compliance_reviewer");
      const cr = await llm.generateJson({ stage: "compliance", promptName: cp.name, promptVersion: cp.version, tier: cp.tier, system: cp.system,
        input: cp.buildInput({ instructions: rules.customInstructions, purchase: { ticker: c.ticker, company: c.company, sector: c.sector, industry: null, event_summary: c.summary } }),
        schema: cp.schema, runId: `cycle-${cycleId}`, maxOutputTokens: cp.maxOutputTokens });
      if (!cr.ok || !cr.data.allowed) { await log(deps, cycleId, c.ticker, "custom_instruction", cr.ok ? cr.data.explanation : "compliance reviewer unavailable"); continue; }
      compliance = "allowed";
    }
    const tier = c.maxTier === "B" && e.conviction_tier === "A" ? "B" : e.conviction_tier;
    entries.push({
      proposal: { tradeCode: `T${dateCode}_${taken + entries.length + 1}`, ticker: c.ticker, tier, quantScore: c.score, primaryEventId: c.eventId, newsUrl: c.url, linkVerified: c.linkOk, decisionPrice: c.price, trustUsed: c.trust, compliance },
      reason: `${e.thesis} Why not priced in: ${e.why_not_priced_in} Exit plan: ${e.exit_plan} Risks: ${e.main_risks.join("; ")}`,
      supportingEventIds: [], sector: c.sector, decisionCallId: Number(r.callId) || 0,
    } as PlannedEntry);
  }
  return { entries, exitReviews: r.data.exits, daySummary: r.data.day_summary, aiFailed: false };
}
