// Risk input builder and the saved plan (ARCHITECTURE 14.3, 14.4). One place builds a RiskInput from live data, used by
// `decide` (phase "decide": planEntries) and `execute` (phase "execute": re-check before sending). The AI proposes; this
// code checks. Numbers come from Alpaca (cash, equity) and the database, never from the AI.
import { and, desc, eq, inArray, lt } from "drizzle-orm";
import type { BrokerAdapter } from "@/lib/broker/types";
import type { ReconcileResult } from "@/lib/broker/reconcile";
import { assertPaperBroker, type Env, type BrakeState } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { cycles, events, portfolio_snapshots, trades } from "@/lib/db/schema";
import type { Clock, IsoDate } from "@/lib/market/types";
import { tradingDateNY } from "@/lib/market/calendar";
import { loadActiveBrakes } from "@/lib/safety/breaker";
import { createWithState } from "@/lib/state/transition";
import type { ActiveRules } from "@/lib/rules/types";
import { recordRiskResult, runRiskChecks } from "./engine";
import type { ActiveBrake, Proposal, RiskCheckId, RiskFail, RiskInput, RiskPass } from "./types";

type Recon = Extract<ReconcileResult, { status: "fresh" }> | null;
export interface PlanDeps { db: Db; broker: BrokerAdapter; clock: Clock; env: Env; brakes: BrakeState }

/** What a saved plan row keeps so `execute` can re-run the checks without the AI (trades.risk_snapshot). */
export interface PlanSnapshot {
  decisionPrice: number; newsUrl: string; linkVerified: boolean; compliance: Proposal["compliance"];
  sector: string | null; plannedQty: number; plannedDollars: number; avgDollarVolumeUsd: number | null;
}

/** Entry proposed by the pipeline: the AI's pick plus the code-checked evidence behind it. */
export interface PlannedEntry {
  proposal: Proposal; reason: string; supportingEventIds: number[]; sector: string | null; decisionCallId: number | null;
}

function isPaper(url: string | undefined): boolean { try { assertPaperBroker(url); return true; } catch { return false; } }
const TWENTY = 20;
export const avgDollarVolume = (bars: { close: number; volume: number }[]): number | null =>
  bars.length === 0 ? null : bars.slice(-TWENTY).reduce((s, b) => s + b.close * b.volume, 0) / Math.min(bars.length, TWENTY);

/** Base equity B (last evening snapshot, else today's first, else now) and peak P (policy section 4, 10). */
export async function equityRef(db: Db, today: IsoDate, equity: number): Promise<{ baseEquity: number | null; peakEquity: number | null }> {
  const [prev] = await db.select({ e: portfolio_snapshots.equity }).from(portfolio_snapshots)
    .where(and(eq(portfolio_snapshots.kind, "postclose"), lt(portfolio_snapshots.trading_date, today)))
    .orderBy(desc(portfolio_snapshots.taken_at)).limit(1);
  const all = await db.select({ e: portfolio_snapshots.equity }).from(portfolio_snapshots);
  const peak = Math.max(equity, ...all.map((r) => Number(r.e)));
  return { baseEquity: prev ? Number(prev.e) : equity, peakEquity: peak };
}

/** Sector of each ticker's primary event, for held positions and plans. */
export async function sectorsOfTrades(db: Db, tradeRows: { ticker: string; primary_event_id: number | null }[]): Promise<Record<string, string | null>> {
  const ids = tradeRows.map((t) => t.primary_event_id).filter((x): x is number => x !== null);
  const evs = ids.length ? await db.select({ id: events.id, sector: events.sector }).from(events).where(inArray(events.id, ids)) : [];
  const byId = new Map(evs.map((e) => [e.id, e.sector]));
  return Object.fromEntries(tradeRows.map((t) => [t.ticker, t.primary_event_id === null ? null : byId.get(t.primary_event_id) ?? null]));
}

/**
 * Yashvi approved (14 Dec 2026): before the open the newest trade is last night's close, so at the morning decision the quote counts
 * as fresh when the system just READ it (and it is no older than 4 days, so a halted stock still fails). At execute the strict 2-minute rule
 * (spec 8.4a) applies to the trade time itself.
 */
export function priceTimeFor(phase: "decide" | "execute", tradeAt: Date | null, now: Date): Date | null {
  if (phase === "execute" || tradeAt === null) return tradeAt;
  return now.getTime() - tradeAt.getTime() <= 4 * 24 * 3600_000 ? now : tradeAt;
}

export async function buildRiskInput(deps: PlanDeps, x: {
  proposal: Proposal; rules: ActiveRules; recon: Recon; phase: "decide" | "execute"; plannedQty?: number;
  sector: string | null; excludeTradeId?: number; activeBrakes?: ActiveBrake[];
  lateWindow?: boolean; // a buy planned in an in-session round may go up to 90 minutes before the close
}): Promise<RiskInput> {
  const { db, broker, clock, env, brakes } = deps;
  const now = clock.now();
  const today = tradingDateNY(now);
  const sym = x.proposal.ticker;
  const [mclock, [day], asset, prices, barsMap, tradeRows] = await Promise.all([
    broker.getClock(), broker.getCalendar(today, today), broker.getAsset(sym), broker.getLatestPrices([sym]), broker.getDailyBars([sym], TWENTY),
    db.select().from(trades).where(inArray(trades.status, ["planned", "submitted", "open", "closing"])),
  ]);
  const paperOk = isPaper(env.ALPACA_BASE_URL);
  const quote = prices[sym];
  const others = tradeRows.filter((t) => t.id !== x.excludeTradeId);
  const sectors = await sectorsOfTrades(db, others);
  const pending = others.filter((t) => t.status === "planned" || t.status === "submitted");
  // minutes to today's open (negative once open); a day with no session counts as closed (tradingDayActive false)
  const minutesToOpen = day ? Math.round((day.openUtc.getTime() - now.getTime()) / 60_000) : Math.round((mclock.nextOpen.getTime() - now.getTime()) / 60_000);
  return {
    proposal: x.proposal, rules: x.rules, recon: x.recon,
    market: {
      isOpen: mclock.isOpen, minutesToOpen,
      latestPrice: quote?.price ?? null, priceAt: priceTimeFor(x.phase, quote?.at ?? null, now), avgDollarVolumeUsd: avgDollarVolume(barsMap[sym] ?? []), sector: x.sector,
      tradingDayActive: !!day && now.getTime() < day.closeUtc.getTime(),
      buyWindowEndMin: x.lateWindow && day ? Math.round((day.closeUtc.getTime() - 90 * 60_000 - day.openUtc.getTime()) / 60_000) : undefined,
      instrument: asset ? { assetClass: asset.assetClass, tradable: asset.tradable && asset.status === "active", isEtf: /\bETF\b|\bETN\b|\bFUND\b|\bTRUST\b/i.test(asset.name), exchange: asset.exchange } : null,
    },
    switches: { paper: env.SIMULATION_MODE ? true : paperOk, tradingEnabled: env.TRADING_ENABLED, dryRun: env.DRY_RUN, brakesOk: brakes.ok },
    pendingBuys: pending.map((t) => {
      const snap = t.risk_snapshot as PlanSnapshot | null;
      return { ticker: t.ticker, qty: t.entry_qty ?? snap?.plannedQty ?? 0, price: snap?.decisionPrice ?? 0, sector: sectors[t.ticker] ?? null };
    }),
    openTradeTickers: others.map((t) => t.ticker), sectorOfHeld: sectors, blockedTickers: x.rules.params.blocked_tickers,
    activeBrakes: x.activeBrakes ?? (await loadActiveBrakes(db, now)), now, phase: x.phase,
    equityRef: await equityRef(db, today, x.recon?.account.equity ?? 0), plannedQty: x.plannedQty,
  };
}

/** Run the 13 checks for each proposed entry in order; approved ones become `planned` trades (H2, H6: reason and link are saved). */
export async function planEntries(deps: PlanDeps, x: {
  cycleId: number; entries: PlannedEntry[]; rules: ActiveRules; recon: Recon;
}): Promise<{ planned: number[]; rejected: { ticker: string; failed: RiskCheckId; code: string }[] }> {
  const { db, clock } = deps;
  const planned: number[] = [], rejected: { ticker: string; failed: RiskCheckId; code: string }[] = [];
  const brakes = await loadActiveBrakes(db, clock.now());
  for (const e of x.entries) {
    const now = clock.now();
    const input = await buildRiskInput(deps, { proposal: e.proposal, rules: x.rules, recon: x.recon, phase: "decide", sector: e.sector, activeBrakes: brakes });
    const r: RiskPass | RiskFail = runRiskChecks(input);
    await recordRiskResult(db, x.cycleId, e.proposal.ticker, r, now);
    if (!r.pass) { rejected.push({ ticker: e.proposal.ticker, failed: r.failed, code: r.code }); continue; }
    const snap: PlanSnapshot = {
      decisionPrice: e.proposal.decisionPrice, newsUrl: e.proposal.newsUrl, linkVerified: e.proposal.linkVerified, compliance: e.proposal.compliance,
      sector: e.sector, plannedQty: r.qty, plannedDollars: r.dollars, avgDollarVolumeUsd: input.market.avgDollarVolumeUsd,
    };
    const id = await createWithState(db, "trade", {
      trade_code: e.proposal.tradeCode, ticker: e.proposal.ticker, conviction_tier: e.proposal.tier, quant_score: e.proposal.quantScore,
      primary_event_id: e.proposal.primaryEventId, supporting_event_ids: e.supportingEventIds, entry_reason: e.reason,
      trust_used: e.proposal.trustUsed, rule_version_id: x.rules.versionId, risk_snapshot: snap, decision_call_id: e.decisionCallId, cycle_id: x.cycleId,
    } as never, "planned", `planned by cycle ${x.cycleId}`, now);
    planned.push(id);
  }
  await db.update(cycles).set({ entries_proposed: x.entries.length, entries_approved: planned.length, updated_at: clock.now() }).where(eq(cycles.id, x.cycleId));
  return { planned, rejected };
}

/** Proposal rebuilt from a saved plan row, for the execute-time re-check. */
export async function proposalOf(db: Db, t: typeof trades.$inferSelect): Promise<Proposal> {
  const snap = t.risk_snapshot as PlanSnapshot;
  return {
    tradeCode: t.trade_code, ticker: t.ticker, tier: (t.conviction_tier ?? "C") as "A" | "B" | "C", quantScore: t.quant_score ?? 0,
    primaryEventId: t.primary_event_id ?? 0, newsUrl: snap.newsUrl, linkVerified: snap.linkVerified, decisionPrice: snap.decisionPrice,
    trustUsed: t.trust_used ?? 0, compliance: snap.compliance,
  };
}
