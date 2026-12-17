// Step 7 trading core (ARCHITECTURE 14.4). Every order goes through submitOrder (the single gate). Closing sales and stops
// are never blocked by switches or brakes (decisions A to C); only new buys are. Reads Alpaca data via run.recon.
import { cancelBuyRemainder } from "@/lib/broker/stop-exit";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { FINAL_ORDER_STATUSES } from "@/lib/broker/types";
import { cycles, events, orders, pending_confirmations, portfolio_snapshots, risk_events, trades } from "@/lib/db/schema";
import type { Db } from "@/lib/db/client";
import { getTradingDay, tradingDateNY } from "@/lib/market/calendar";
import type { IsoDate, TradingDay } from "@/lib/market/types";
import { adverseNewsTickers } from "@/lib/pipeline/adverse";
import { evaluateCap } from "@/lib/risk/cap";
import { runRiskChecks } from "@/lib/risk/engine";
import { recordRiskResult } from "@/lib/risk/engine";
import { decideExit, deadlineFor, ruleChangeNeeded, stopPrice, type ExitCode } from "@/lib/risk/exits";
import { evaluateHalts, type HaltState } from "@/lib/risk/halts";
import { buildRiskInput, equityRef, proposalOf, type PlanSnapshot } from "@/lib/risk/plan";
import type { ActiveRules } from "@/lib/rules/types";
import { loadActiveRules } from "@/lib/rules/loader";
import { createOrderBreaker, loadActiveBrakes, tripBrake, type RunAllowance } from "@/lib/safety/breaker";
import { submitOrder, type GateContext, type OrderIntent } from "@/lib/safety/order-gate";
import { transition } from "@/lib/state/transition";
import { queueAlert } from "./alerts";
import type { JobDeps, JobRun } from "./context";

export interface ExitSummary { exitsSent: number; exitsFailed: number; stopsFilled: number }
export interface EntrySummary { sent: number; cancelled: number; refused: number }
type Trade = typeof trades.$inferSelect;
const MS_DAY = 24 * 60 * 60 * 1000; // calendar span for loading a calendar window only

const isFinal = (s: string) => (FINAL_ORDER_STATUSES as readonly string[]).includes(s);
const usd = (n: number) => `$${n.toFixed(2)}`;

export async function loadCalendar(deps: JobDeps, at: Date): Promise<TradingDay[]> {
  const from = tradingDateNY(new Date(at.getTime() - 21 * MS_DAY)), to = tradingDateNY(new Date(at.getTime() + 21 * MS_DAY));
  return deps.broker.getCalendar(from, to);
}

export interface TradingEnv { rules: ActiveRules; calendar: TradingDay[] }
export async function loadTradingEnv(deps: JobDeps): Promise<TradingEnv> {
  const now = deps.clock.now();
  return { rules: await loadActiveRules(deps.db, now), calendar: await loadCalendar(deps, now) };
}

async function liveStopTradeIds(db: Db, ids: number[]): Promise<Set<number>> {
  if (ids.length === 0) return new Set();
  const rows = await db.select().from(orders).where(and(inArray(orders.trade_id, ids), eq(orders.purpose, "stop")));
  return new Set(rows.filter((o) => !isFinal(o.status)).map((o) => o.trade_id as number));
}

/** What this run may send: today's plan, trades that need a stop, trades that may be sold (section 7.5 item 2). */
export async function buildAllowance(db: Db): Promise<RunAllowance> {
  const rows = await db.select().from(trades).where(inArray(trades.status, ["planned", "open", "closing"]));
  const open = rows.filter((t) => t.status === "open");
  const live = await liveStopTradeIds(db, open.map((t) => t.id));
  return {
    entryTradeIds: rows.filter((t) => t.status === "planned").map((t) => t.id),
    stopTradeIds: open.filter((t) => !live.has(t.id)).map((t) => t.id),
    exitTradeIds: rows.filter((t) => t.status === "open" || t.status === "closing").map((t) => t.id),
  };
}

export async function buildGateContext(run: JobRun, deps: JobDeps, rules: ActiveRules, allowance: RunAllowance): Promise<GateContext> {
  const breaker = await createOrderBreaker({ db: deps.db, clock: deps.clock, brakes: deps.brakes, runId: String(run.runId), tradingDate: run.tradingDate, allowance });
  return {
    broker: deps.broker, db: deps.db, clock: deps.clock, env: deps.env, brakes: deps.brakes, activeBrakes: await loadActiveBrakes(deps.db, deps.clock.now()),
    breaker, recon: run.recon, hardCapPct: rules.params.hard_cap_pct, runId: String(run.runId), jobName: run.jobName,
  };
}

/** Halts (policy section 4): trips a brake the first time a limit is crossed. A halt stops new buys only. */
export async function checkHalts(run: JobRun, deps: JobDeps, rules: ActiveRules): Promise<HaltState | null> {
  if (!run.recon) return null;
  const now = deps.clock.now();
  const ref = await equityRef(deps.db, run.tradingDate, run.recon.account.equity);
  const state = evaluateHalts({
    equity: run.recon.account.equity, baseEquity: ref.baseEquity, peakEquity: ref.peakEquity, params: rules.params,
    activeBrakes: await loadActiveBrakes(deps.db, now), now,
  });
  for (const kind of state.newlyTripped) {
    await tripBrake(deps.db, { brake: "halt", detail: { kind, equity: run.recon.account.equity }, at: now });
    await queueAlert(deps.db, { key: `halt-${kind}`, subject: "Trading paused by a safety stop", at: now,
      text: kind === "daily_loss" ? `Equity fell ${state.dailyLossPct?.toFixed(2)}% today. New buying stopped for today; selling continues.`
        : `Equity is ${state.drawdownPct?.toFixed(2)}% below its peak. New buying is stopped until a person clears it; selling continues.` });
  }
  return state;
}

const exitText = (code: ExitCode, t: Trade, price: number | null): string => ({
  stop_loss: `Price ${price === null ? "reached" : usd(price)} fell to the stop ${t.stop_price === null ? "" : usd(t.stop_price)}.`,
  take_profit: `Price ${price === null ? "reached" : usd(price)} reached the take-profit level (+6% from the average fill).`,
  adverse_news: "Confirmed bad news on this company after we bought.",
  rule_change: "A new rule made this position non-compliant.",
  cap_protection: "Position grew to the sell-all trigger below the position limit.",
  halt: "Sold on Karthik's liquidate order.",
  pilot_end: "Last pilot day: everything is sold by the close.",
  time_limit: "Held for the maximum number of trading days.",
} as Record<ExitCode, string>)[code];

/** Sells what must be sold. Sales are never blocked by switches or brakes. `deadline_only` is for sweep and final-check. */
export async function runExitScan(run: JobRun, deps: JobDeps, rules: ActiveRules, calendar: TradingDay[], gate: GateContext, scope: "all" | "deadline_only"): Promise<ExitSummary> {
  const sum: ExitSummary = { exitsSent: 0, exitsFailed: 0, stopsFilled: 0 };
  const { db, clock } = deps, now = clock.now(), recon = run.recon;
  const held = await db.select().from(trades).where(inArray(trades.status, ["open", "closing"]));
  if (held.length === 0) return sum;
  // Karthik's confirmed "sell everything" (tier 2, 11.3): applies to every position opened before he said yes, whenever the yes came (QA F4).
  const liqRows = await db.select().from(pending_confirmations).where(and(eq(pending_confirmations.status, "accepted"), sql`${pending_confirmations.patch}->>'liquidate' = 'true'`));
  const liqAt = liqRows.map((r) => r.resolved_at).filter((d): d is Date => d !== null && now.getTime() - d.getTime() < 3 * 24 * 3600_000);
  const liquidatedBy = (t: Trade): boolean => scope === "all" && liqAt.some((d) => d > (t.entry_at ?? t.created_at));
  if (!recon) { await queueAlert(db, { key: "exit-stale", subject: "Cannot check positions", text: "Alpaca data was stale, so exits used the last saved state only.", at: now }); return sum; }
  const adverse = scope === "all"
    ? await adverseNewsTickers(db, held.filter((t) => t.status === "open").map((t) => ({ ticker: t.ticker, since: t.entry_at ?? t.created_at })))
    : new Set<string>();
  const sectors = new Map<number, string | null>();
  for (const t of held) {
    if (t.primary_event_id !== null) { const [e] = await db.select({ s: events.sector }).from(events).where(eq(events.id, t.primary_event_id)); sectors.set(t.id, e?.s ?? null); }
  }
  const send = async (t: Trade, reason: ExitCode, text: string): Promise<void> => {
    const intent: OrderIntent = { purpose: "exit", tradeId: t.id, reason, reasonText: text };
    try {
      const res = await submitOrder(intent, gate);
      if (res.sent) sum.exitsSent++; else {
        sum.exitsFailed++;
        await queueAlert(db, { key: `exit-failed-${t.ticker}`, subject: `Sale of ${t.ticker} not sent`, text: `${reason}: ${res.detail}`, at: now });
      }
    } catch (err) { // one stuck sale must not stop the others (QA F3, H3)
      sum.exitsFailed++;
      await queueAlert(db, { key: `exit-failed-${t.ticker}`, subject: `Sale of ${t.ticker} failed`, text: `${reason}: ${err instanceof Error ? err.name : "error"}. The other sales go on.`, at: now });
    }
  };
  for (const t of held) {
    if (t.status === "closing") { await send(t, (t.exit_reason_code ?? "time_limit") as ExitCode, t.exit_reason_text ?? "Retrying the sale."); continue; }
    const pos = recon.positions.find((p) => p.symbol === t.ticker && p.side === "long");
    if (!pos || t.entry_price === null) continue;
    const entryDate: IsoDate = tradingDateNY(t.entry_at ?? t.created_at);
    const dl = deadlineFor(calendar, entryDate, rules.params.max_hold_trading_days, deps.env.PILOT_END_DATE, deps.env.CLOSE_ALL_AT_PILOT_END);
    const pendingBuy = recon.openOrders.filter((o) => o.symbol === t.ticker && o.side === "buy").reduce((s, o) => s + Math.max((o.qty ?? 0) - o.filledQty, 0) * pos.currentPrice, 0);
    const cap = evaluateCap({ heldValue: pos.marketValue, pendingBuyValue: pendingBuy, equity: recon.account.equity, rules, dataAgeMs: now.getTime() - recon.freshAt.getTime() });
    if (cap.action === "sell" && cap.hardBreach) {
      await db.insert(risk_events).values({ ticker: t.ticker, rule_id: "cap_hard_breach", detail: `${t.ticker} above the position limit`, severity: "high", at: now });
      await queueAlert(db, { key: `breach-${t.ticker}`, subject: `${t.ticker} went above the position limit`, text: "Sold at once under cap protection.", at: now });
    }
    const ruleChange = ruleChangeNeeded({
      ticker: t.ticker, sector: sectors.get(t.id) ?? null, positionValue: pos.marketValue, equity: recon.account.equity, rules, deadlineDate: dl.date,
      today: run.tradingDate, entryDate, calendar, pilotEndDate: deps.env.PILOT_END_DATE, closeAll: deps.env.CLOSE_ALL_AT_PILOT_END,
    });
    const code = decideExit({
      entryAvgFill: t.entry_price, stopPriceAtBroker: t.stop_price, stopFilledAtBroker: false, latestPrice: pos.currentPrice, rules, cap,
      liquidateAll: liquidatedBy(t), ruleChange, adverseNews: adverse.has(t.ticker), entryDate, calendar, pilotEndDate: deps.env.PILOT_END_DATE,
      closeAllAtPilotEnd: deps.env.CLOSE_ALL_AT_PILOT_END, now,
    });
    if (!code) continue;
    if (scope === "deadline_only" && code !== "time_limit" && code !== "pilot_end") continue;
    await send(t, code, exitText(code, t, pos.currentPrice));
  }
  return sum;
}

/** Sets the stop price and deadline once, then places the GTC stop for every filled trade without one (section 5.1). */
export async function placeMissingStops(run: JobRun, deps: JobDeps, rules: ActiveRules, calendar: TradingDay[], gate: GateContext): Promise<number> {
  const { db, clock } = deps, now = clock.now();
  const open = await db.select().from(trades).where(eq(trades.status, "open"));
  const live = await liveStopTradeIds(db, open.map((t) => t.id));
  let placed = 0;
  for (const t of open) {
    if (live.has(t.id) || !t.entry_qty || t.entry_price === null) continue;
    if (t.stop_price === null || t.exit_deadline_date === null) {
      const entryDate = tradingDateNY(t.entry_at ?? t.created_at);
      const dl = deadlineFor(calendar, entryDate, rules.params.max_hold_trading_days, deps.env.PILOT_END_DATE, deps.env.CLOSE_ALL_AT_PILOT_END);
      t.stop_price = stopPrice(t.entry_price, rules.params.stop_loss_pct); t.exit_deadline_date = dl.date;
      await db.update(trades).set({ stop_price: t.stop_price, exit_deadline_date: dl.date, updated_at: now }).where(eq(trades.id, t.id));
    }
    const res = await submitOrder({ purpose: "stop", tradeId: t.id }, gate);
    if (res.sent) placed++;
    else await queueAlert(db, { key: `stop-failed-${t.ticker}`, subject: `Stop for ${t.ticker} not placed`, text: res.detail, at: now });
  }
  // A buy that only partly filled leaves an open remainder: cancel it so the position stays what the stop covers.
  for (const t of open) {
    const rest = run.recon?.openOrders.find((o) => o.clientOrderId === t.entry_client_order_id);
    if (rest) await cancelBuyRemainder(deps.broker, rest.brokerOrderId);
  }
  return placed;
}

/** `execute` only. DRY_RUN cancels the plan (E3). Otherwise a fresh risk check per planned trade, sells already done. */
export async function runEntries(run: JobRun, deps: JobDeps, rules: ActiveRules, calendar: TradingDay[], gate: GateContext): Promise<EntrySummary> {
  const { db, clock } = deps, sum: EntrySummary = { sent: 0, cancelled: 0, refused: 0 };
  const planned = await db.select().from(trades).where(eq(trades.status, "planned")).orderBy(desc(trades.quant_score));
  const cancel = async (t: Trade, why: string) => { await transition(db, "trade", t.id, "cancelled", { from: "planned", reason: why, at: clock.now() }); sum.cancelled++; };
  const today = getTradingDay(calendar, run.tradingDate);
  const planAt = new Map((await db.select().from(cycles).where(eq(cycles.trading_date, run.tradingDate))).filter((c) => c.round > 1).map((c) => [c.id, c.updated_at]));
  const cycleDate = new Map((await db.select({ id: cycles.id, d: cycles.trading_date }).from(cycles)).map((c) => [c.id, c.d]));
  for (const t of planned) {
    if (deps.env.DRY_RUN) { await cancel(t, "dry_run"); continue; }
    if (t.cycle_id !== null && cycleDate.get(t.cycle_id) !== run.tradingDate) { await cancel(t, "stale_plan"); continue; } // a plan from an earlier day never buys on today's open
    const late = t.cycle_id !== null && planAt.has(t.cycle_id); // planned in an in-session round
    // An evening plan goes stale 2 h after the open; an in-session plan, 2 h after it was made.
    const staleFrom = late ? Math.max(today.openUtc.getTime(), planAt.get(t.cycle_id!)?.getTime() ?? 0) : today.openUtc.getTime();
    if (clock.now().getTime() > staleFrom + 2 * 3_600_000) { await cancel(t, "stale_plan"); continue; }
    const snap = t.risk_snapshot as PlanSnapshot | null;
    if (!snap) { await cancel(t, "no_saved_plan"); continue; }
    const input = await buildRiskInput(deps, { proposal: await proposalOf(db, t), rules, recon: run.recon, phase: "execute", plannedQty: snap.plannedQty, sector: snap.sector, excludeTradeId: t.id, lateWindow: late });
    const r = runRiskChecks(input);
    await recordRiskResult(db, null, t.ticker, r, clock.now());
    if (!r.pass && r.code === "stale_data") { sum.refused++; continue; } // thin stocks can go 2 minutes without a trade: stay planned, the next monitor tries again until open + 2 h (QA F7)
    if (!r.pass) { await cancel(t, `risk_${r.code}`); sum.refused++; continue; }
    const res = await submitOrder({ purpose: "entry", tradeId: t.id, riskPass: r }, gate);
    if (res.sent) sum.sent++; else sum.refused++;
  }
  return sum;
}

export async function takeSnapshot(deps: JobDeps, run: JobRun, kind: "open" | "monitor" | "postclose", spy: number | null = null): Promise<void> {
  if (!run.recon) return;
  const { account, positions } = run.recon;
  const value = positions.reduce((s, p) => s + p.marketValue, 0);
  await deps.db.insert(portfolio_snapshots).values({
    taken_at: deps.clock.now(), equity: account.equity, cash: account.cash, positions_value: value, positions: positions.map((p) => ({ symbol: p.symbol, qty: p.qty, marketValue: p.marketValue })),
    spy_price: spy, trading_date: run.tradingDate, kind,
  });
}

/** SPY latest price for the benchmark line; null if the quote is missing (never blocks a job). */
export async function spyPrice(deps: JobDeps): Promise<number | null> {
  try { return (await deps.broker.getLatestPrices(["SPY"])).SPY?.price ?? null; } catch { return null; }
}
