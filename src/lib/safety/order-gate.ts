// THE single order gate (spec Part 7.5 item 1, 7.6 "irreversible line", 7.7, 8.4; docs/ARCHITECTURE.md 4.1, 13.1).
// The only module that builds a GatedOrder and the only one that calls submitWithLookup, so it is the only road to
// BrokerAdapter.placeOrder. Decisions A to C: no switch, brake or count can block a closing sale or a protective
// stop for a known trade; only G1, G2, G4, G5 and G8 can. A refusal never throws: it returns a typed result,
// carries a GateRefusedError and writes a risk_events row.
import { desc, eq } from "drizzle-orm";
import { assertPaperBroker, type BrakeState, type Env } from "@/lib/config/env";
import { orders, risk_events, trades, type EXIT_REASONS } from "@/lib/db/schema";
import { assertIdMatchesKind, clientOrderId } from "@/lib/broker/order-ids";
import type { ReconcileDb, ReconcileResult } from "@/lib/broker/reconcile";
import { cancelStopBeforeSell } from "@/lib/broker/stop-exit";
import { submitWithLookup } from "@/lib/broker/submit";
import {
  AppError, FINAL_ORDER_STATUSES, GateRefusedError, OrderOutcomeUnknownError, type BrokerAdapter, type BrokerOrder,
  type GatedOrder as Sealed, type OrderRequest, type Position,
} from "@/lib/broker/types";
import type { Clock } from "@/lib/market/types";
import { HARD_CAP_CEILING_PCT } from "@/lib/risk/ceilings";
import { MAX_DATA_AGE_MS, MAX_FUTURE_SKEW_MS } from "@/lib/risk/money";
import type { ActiveBrake, RiskPass } from "@/lib/risk/types";
import { transition } from "@/lib/state/transition";
import type { DbOrTx } from "@/lib/state/types";
import type { OrderBreaker } from "./breaker";

export type GateRule =
  | "G1_not_paper" | "G2_dry_run" | "G3_trading_disabled" | "G4_trade_state" | "G5_order_id_used"
  | "G6_brake_active" | "G7_risk_check_stale" | "G8_quantity" | "G9_breaker";
export type ExitReason = (typeof EXIT_REASONS)[number];
export type OrderIntent =
  | { purpose: "entry"; tradeId: number; riskPass: RiskPass }
  | { purpose: "stop"; tradeId: number }
  | { purpose: "exit"; tradeId: number; reason: ExitReason; reasonText: string };

export interface GateContext {
  broker: BrokerAdapter; db: ReconcileDb; clock: Clock;
  env: Pick<Env, "ALPACA_BASE_URL" | "TRADING_ENABLED" | "DRY_RUN" | "SIMULATION_MODE">;
  brakes: BrakeState;
  activeBrakes: ActiveBrake[];
  breaker: OrderBreaker;
  recon: Extract<ReconcileResult, { status: "fresh" }> | null; // null = stale: entries refused (G7)
  /** Active rule version's hard_cap_pct (rules.params.hard_cap_pct). Absent = 10. Never used above 20. */
  hardCapPct?: number;
  runId: string; jobName: string;
}
export type GateResult =
  | { sent: true; order: BrokerOrder; clientOrderId: string }
  | { sent: false; refusedBy: "gate"; rule: GateRule; detail: string; error: GateRefusedError }
  | { sent: false; refusedBy: "broker"; code: string; detail: string };

type Trade = typeof trades.$inferSelect;
const DEFAULT_HARD_CAP_PCT = 10; // H4 backstop when the caller passes no limit; the risk engine applies the 8% new-buy cap itself
/** The active rule version's hard cap, never above the absolute ceiling (spec 11.3 allows up to 20). */
// Missing limit -> default. A present but NaN or non-positive limit refuses every buy (cap 0), so the ceiling can never be switched off (QA-H1).
const hardCapOf = (ctx: GateContext) => {
  const v = ctx.hardCapPct ?? DEFAULT_HARD_CAP_PCT;
  return Number.isFinite(v) && v > 0 ? Math.min(v, HARD_CAP_CEILING_PCT) : 0;
};
const isFinal = (s: string) => (FINAL_ORDER_STATUSES as readonly string[]).includes(s);
const seal = (r: OrderRequest) => r as Sealed; // the only place a GatedOrder is made (checked by tests/unit/gate-code-search.test.ts)

export async function submitOrder(intent: OrderIntent, ctx: GateContext): Promise<GateResult> {
  const { db, broker, clock, env } = ctx;
  const now = clock.now();
  const [trade] = await db.select().from(trades).where(eq(trades.id, intent.tradeId));
  const severity = intent.purpose === "entry" ? "medium" : "high"; // a blocked closing order is serious
  const refuse = async (rule: GateRule, detail: string): Promise<GateResult> => {
    await db.insert(risk_events).values({ rule_id: rule, ticker: trade?.ticker ?? null, detail: `${intent.purpose}: ${detail}`, severity, at: now });
    return { sent: false, refusedBy: "gate", rule, detail, error: new GateRefusedError(rule, detail, { code: rule }) };
  };

  // G1 paper only
  const paper = broker.kind === "sim" ? env.SIMULATION_MODE : broker.kind === "alpaca_paper" && isPaperUrl(env.ALPACA_BASE_URL);
  if (!paper) return refuse("G1_not_paper", "Broker is not the paper account.");
  // G2 dry run blocks every real order
  if (env.DRY_RUN) return refuse("G2_dry_run", "DRY_RUN is on: no order is sent.");
  // G3 trading switch: new buys only (decision A)
  if (intent.purpose === "entry" && !env.TRADING_ENABLED) return refuse("G3_trading_disabled", "TRADING_ENABLED is off: no new buys.");
  // G4 trade state
  if (!trade) return refuse("G4_trade_state", `Trade ${intent.tradeId} not found.`);
  const prior = await db.select().from(orders).where(eq(orders.trade_id, trade.id)).orderBy(desc(orders.id));
  const live = (p: string) => prior.some((o) => o.purpose === p && !isFinal(o.status));
  const stateWhy = stateProblem(intent.purpose, trade, live("stop"));
  if (stateWhy) return refuse("G4_trade_state", stateWhy);
  // G5 client order ID never used
  const kind = intent.purpose === "entry" ? "B" : intent.purpose === "stop" ? "STP" : "S";
  const attempt = intent.purpose === "entry" ? 1 : prior.filter((o) => o.purpose === intent.purpose).length + 1;
  const id = clientOrderId(trade.trade_code, kind, attempt);
  let seenAtBroker: boolean;
  try { seenAtBroker = (await broker.getOrderByClientId(id)) !== null; } catch { return refuse("G5_order_id_used", `Could not check whether client order ID ${id} was used; nothing was sent.`); } // QA-L2
  if (prior.some((o) => o.client_order_id === id) || seenAtBroker) {
    return refuse("G5_order_id_used", `Client order ID ${id} was already used.`);
  }
  // G6 brakes (buys only; a blank or invalid brake blocks buys, decision B)
  if (intent.purpose === "entry") {
    if (!ctx.brakes.ok) return refuse("G6_brake_active", `Brake values missing or invalid: ${ctx.brakes.missing.join(", ")}.`);
    if (ctx.activeBrakes.length > 0) return refuse("G6_brake_active", `Active: ${ctx.activeBrakes.map((b) => b.brake).join(", ")}.`);
    // G7 fresh data and a second look at cash (never buying power) and the 10% line
    const why = riskProblem(intent.riskPass, ctx.recon, now, hardCapOf(ctx));
    if (why) return refuse("G7_risk_check_stale", why);
  }
  // G9 order breaker
  const verdict = await ctx.breaker.check(intent);
  if (!verdict.ok) return refuse(verdict.why === "brake_missing" ? "G6_brake_active" : "G9_breaker", `Order breaker: ${verdict.why}.`);
  // G8 quantity, stop first (cancel-before-sell)
  let qty = intent.purpose === "entry" ? intent.riskPass.qty : 0;
  if (intent.purpose !== "entry") {
    if (intent.purpose === "exit" && trade.stop_client_order_id) await cancelStopBeforeSell(broker, clock, trade.stop_client_order_id);
    const pos = (await broker.getPositions()).find((p) => p.symbol === trade.ticker);
    const q = quantityFor(intent.purpose, trade, pos);
    if (typeof q === "string") return refuse("G8_quantity", q);
    if ((await broker.listOrders({ status: "open", symbols: [trade.ticker] })).some((o) => o.side === "sell")) {
      return refuse("G8_quantity", "Another live sell order exists for this symbol.");
    }
    qty = q;
  }

  const req: OrderRequest = intent.purpose === "entry"
    ? { kind: "entry_buy", symbol: trade.ticker, qty, type: "market", timeInForce: "day", clientOrderId: id }
    : intent.purpose === "exit"
      ? { kind: "exit_sell", symbol: trade.ticker, qty, type: "market", timeInForce: "day", clientOrderId: id }
      : { kind: "protective_stop", symbol: trade.ticker, qty, type: "stop", stopPrice: trade.stop_price!, timeInForce: "gtc", clientOrderId: id };
  assertIdMatchesKind(req);

  // Row first (pending_submit), then the send: a lost reply is then found by ID, never re-sent blind.
  try {
    await db.transaction(async (tx) => {
      await tx.insert(orders).values({
        client_order_id: id, trade_id: trade.id, side: req.kind === "entry_buy" ? "buy" : "sell", qty, type: req.type, status: "pending_submit",
        purpose: intent.purpose, time_in_force: req.timeInForce, stop_price: req.kind === "protective_stop" ? req.stopPrice : null,
        created_at: now, updated_at: now,
      });
      const col = intent.purpose === "entry" ? { entry_client_order_id: id, entry_qty: qty }
        : intent.purpose === "stop" ? { stop_client_order_id: id } : { exit_client_order_id: id, exit_qty: qty };
      await tx.update(trades).set({ ...col, updated_at: now }).where(eq(trades.id, trade.id));
    });
  } catch (err) {
    if (isUniqueViolation(err)) return refuse("G5_order_id_used", `Client order ID ${id} was already used.`);
    throw err;
  }

  let order: BrokerOrder;
  try {
    order = await submitWithLookup(broker, seal(req), { clock, onSend: (cid, n) => ctx.breaker.recordSend(cid, n) });
  } catch (err) {
    if (err instanceof OrderOutcomeUnknownError || !(err instanceof AppError)) throw err; // row stays pending_submit; reconcile settles it
    return brokerRefused(db, trade, intent.purpose, id, err, now);
  }

  await db.update(orders).set({
    alpaca_order_id: order.brokerOrderId, status: order.status, submitted_at: order.submittedAt, filled_qty: order.filledQty,
    filled_avg_price: order.filledAvgPrice, updated_at: now,
  }).where(eq(orders.client_order_id, id));
  if (intent.purpose === "entry") {
    await transition(db as unknown as DbOrTx, "trade", trade.id, "submitted", { from: "planned", reason: `entry order ${id} sent`, at: now });
  } else if (intent.purpose === "exit" && trade.status === "open") {
    await transition(db as unknown as DbOrTx, "trade", trade.id, "closing", {
      from: "open", reason: `${intent.reason}: ${intent.reasonText}`, at: now, patch: { exit_reason_code: intent.reason, exit_reason_text: intent.reasonText },
    });
  }
  return { sent: true, order, clientOrderId: id };
}

function isPaperUrl(url: string | undefined): boolean {
  try { assertPaperBroker(url); return true; } catch { return false; }
}

function stateProblem(purpose: OrderIntent["purpose"], t: Trade, liveStop: boolean): string | null {
  if (purpose === "entry") return t.status === "planned" ? null : `Buy needs a planned trade, this one is ${t.status}.`;
  if (purpose === "exit") return t.status === "open" || t.status === "closing" ? null : `Sell needs an open or closing trade, this one is ${t.status}.`;
  if (t.status !== "open") return `Stop needs an open trade, this one is ${t.status}.`;
  if (!t.entry_qty || t.entry_qty <= 0) return "Stop needs a filled quantity.";
  if (t.stop_price === null || t.stop_price <= 0) return "Stop needs a stop price on the trade.";
  return liveStop ? "A live stop already exists." : null;
}

/** Fresh data and a second check of cash (Alpaca cash, never buying power) before any buy (8.3, 8.4a). */
function riskProblem(r: RiskPass, recon: GateContext["recon"], now: Date, capPct: number): string | null {
  if (!recon) return "Alpaca data is stale: no buy.";
  if (!recon.buysAllowed) return "Account is not active or trading is blocked.";
  if (now.getTime() - r.dataFreshAt.getTime() > MAX_DATA_AGE_MS || r.dataFreshAt.getTime() - now.getTime() > MAX_FUTURE_SKEW_MS) return "Risk check data is older than 2 minutes or dated in the future.";
  if (now.getTime() - recon.freshAt.getTime() > MAX_DATA_AGE_MS || recon.freshAt.getTime() - now.getTime() > MAX_FUTURE_SKEW_MS) return "Alpaca data is older than 2 minutes or dated in the future.";
  if (!Number.isInteger(r.qty) || r.qty < 1) return "Quantity must be at least one whole share.";
  if (r.dollars > recon.account.cash) return "Order is larger than cash.";
  if (r.dollars > (recon.account.equity * capPct) / 100) return `Order is above ${capPct}% of equity.`;
  return null;
}

/** Sell and stop quantity never above the broker position (no accidental short). Returns the quantity or a reason. */
function quantityFor(purpose: "stop" | "exit", t: Trade, pos: Position | undefined): number | string {
  if (!pos || pos.side !== "long" || !Number.isInteger(pos.qty) || pos.qty <= 0) return "No long whole-share position at the broker.";
  if (purpose === "exit") return pos.qty;
  return (t.entry_qty ?? 0) <= pos.qty ? t.entry_qty! : `Stop quantity ${t.entry_qty} is above the position ${pos.qty}.`;
}

async function brokerRefused(
  db: ReconcileDb, trade: Trade, purpose: OrderIntent["purpose"], id: string, err: AppError, now: Date,
): Promise<GateResult> {
  await db.update(orders).set({ status: "rejected", updated_at: now }).where(eq(orders.client_order_id, id));
  await db.insert(risk_events).values({
    rule_id: "broker_refused", ticker: trade.ticker, detail: `${purpose} ${id}: ${err.code}`, severity: purpose === "entry" ? "medium" : "high", at: now,
  });
  if (purpose === "entry") {
    await transition(db as unknown as DbOrTx, "trade", trade.id, "rejected", { from: "planned", reason: `broker_error: ${err.code}`, at: now });
  } // exit or stop: trade unchanged; the next monitor run tries again with a suffixed ID
  return { sent: false, refusedBy: "broker", code: err.code, detail: `Broker refused the ${purpose} order (${err.code}).` };
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
}
