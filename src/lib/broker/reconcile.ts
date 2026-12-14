// Reconcile (spec Part 7.4 "Reconcile first", 8.4a; docs/ARCHITECTURE.md section 3.3). Alpaca is the source of
// truth; the database mirrors it. This function only READS from the broker and WRITES to the database. It never
// places or cancels an order, and it never sells an unknown position (no news event, so no written reason: H2).
//
// Trade moves (all through transition()): submitted -> open/rejected/cancelled from the buy, closing -> closed from the sell,
// open -> closed when the GTC stop filled (closeTradeFromFilledStop). Other moves belong to the order gate and the jobs. An open trade with no position and no filled stop raises a high flag.
import { and, eq, gte, inArray, notInArray, sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { Clock } from "@/lib/market/types";
import * as schema from "@/lib/db/schema";
import { closeTradeFromFilledStop } from "@/lib/state/trades";
import { transition } from "@/lib/state/transition";
import type { DbOrTx } from "@/lib/state/types";
import { parseClientOrderId } from "./order-ids";
import { AppError, FINAL_ORDER_STATUSES, type Account, type BrokerAdapter, type BrokerOrder, type Position } from "./types";

export type ReconcileDb = PgDatabase<PgQueryResultHKT, typeof schema>;

export const MAX_DATA_AGE_MS = 2 * 60_000; // spec 8.4a
const ORDER_LOOKBACK_MS = 3 * 86_400_000; // pilot trades live at most 3 trading days (D1)
const FLAG_REPEAT_MS = 24 * 3_600_000; // the same flag is written once a day, not at every 15-minute run
const TOLERANCE = 0.02; // dollars

export type Discrepancy =
  | { kind: "untracked_position"; symbol: string; qty: number } // at Alpaca, no matching trade row
  | { kind: "short_or_fractional_position"; symbol: string; qty: number }
  | { kind: "quantity_mismatch"; symbol: string; tradeId: number; dbQty: number; alpacaQty: number }
  | { kind: "position_missing"; symbol: string; tradeId: number; tradeCode: string } // open trade, nothing at Alpaca (exit filled while off?)
  | { kind: "order_unmirrorable"; clientOrderId: string; reason: string }
  | { kind: "equity_mismatch"; difference: number };

export type ReconcileResult =
  | {
      status: "fresh";
      /** False when the account is not ACTIVE or trading is blocked: callers make no new buys (T-REC-15). */
      buysAllowed: boolean;
      account: Account; // the cash for every risk check comes from here, never from the database (K5)
      positions: Position[];
      openOrders: BrokerOrder[];
      freshAt: Date;
      discrepancies: Discrepancy[];
    }
  | {
      /** A read failed or the data is older than 2 minutes. Database untouched. Callers: no new buys, alert the admin. */
      status: "stale";
      buysAllowed: false;
      reason: string; // an error code, never a message
      discrepancies: [];
    };

export interface ReconcileDeps { broker: BrokerAdapter; db: ReconcileDb; clock: Clock }

const TRACKED_TRADE_STATUSES = ["submitted", "open", "closing"] as const;

export async function reconcile({ broker, db, clock }: ReconcileDeps): Promise<ReconcileResult> {
  let account: Account, positions: Position[], recent: BrokerOrder[];
  try {
    const after = new Date(clock.now().getTime() - ORDER_LOOKBACK_MS);
    // A GTC stop can be older than the look-back window (long weekend) and still fill: look every unfinished order up by ID.
    const pending = await db.select({ id: schema.orders.client_order_id }).from(schema.orders)
      .where(notInArray(schema.orders.status, [...FINAL_ORDER_STATUSES]));
    let older: (BrokerOrder | null)[];
    [account, positions, recent, older] = await Promise.all([
      broker.getAccount(), broker.getPositions(), broker.listOrders({ status: "all", after }),
      Promise.all(pending.map((r) => broker.getOrderByClientId(r.id))),
    ]);
    const seen = new Set(recent.map((o) => o.clientOrderId));
    recent = [...recent, ...older.filter((o): o is BrokerOrder => o !== null && !seen.has(o.clientOrderId))];
  } catch (err) {
    return { status: "stale", buysAllowed: false, reason: err instanceof AppError ? err.code : "RECONCILE_READ_FAILED", discrepancies: [] };
  }
  const now = clock.now();
  const oldest = Math.min(account.fetchedAt.getTime(), ...positions.map((p) => p.fetchedAt.getTime()));
  if (now.getTime() - oldest > MAX_DATA_AGE_MS || oldest - now.getTime() > 5_000) { // too old, or stamped in the future (QA-L4)
    return { status: "stale", buysAllowed: false, reason: "RECONCILE_DATA_TOO_OLD", discrepancies: [] };
  }

  const discrepancies = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('anchorline_reconcile'))`); // parallel runs queue up
    const out: Discrepancy[] = [];
    const flag = async (rule_id: string, ticker: string, detail: string, severity: "low" | "medium" | "high" = "high") => {
      const since = new Date(now.getTime() - FLAG_REPEAT_MS);
      const dup = await tx.select({ id: schema.risk_events.id }).from(schema.risk_events)
        .where(and(eq(schema.risk_events.rule_id, rule_id), eq(schema.risk_events.ticker, ticker),
          eq(schema.risk_events.detail, detail), gte(schema.risk_events.at, since))).limit(1);
      if (dup.length === 0) await tx.insert(schema.risk_events).values({ rule_id, ticker, detail, severity, at: now });
    };

    // 1. Orders: mirror every ANCH- order. An order missing from the database is adopted (a lost reply, K12).
    const ours = recent.filter((o) => parseClientOrderId(o.clientOrderId) !== null);
    const known = ours.length === 0 ? [] : await tx.select({ id: schema.orders.client_order_id }).from(schema.orders)
      .where(inArray(schema.orders.client_order_id, ours.map((o) => o.clientOrderId)));
    const knownIds = new Set(known.map((r) => r.id));
    for (const o of ours) {
      const parsed = parseClientOrderId(o.clientOrderId)!;
      if (o.qty === null || !Number.isInteger(o.qty) || !Number.isInteger(o.filledQty)) {
        out.push({ kind: "order_unmirrorable", clientOrderId: o.clientOrderId, reason: "quantity is not a whole number" });
        continue;
      }
      const fields = {
        alpaca_order_id: o.brokerOrderId, status: o.status, filled_qty: o.filledQty, filled_avg_price: o.filledAvgPrice,
        submitted_at: o.submittedAt, filled_at: o.filledAt, updated_at: now,
      };
      if (knownIds.has(o.clientOrderId)) {
        await tx.update(schema.orders).set(fields).where(eq(schema.orders.client_order_id, o.clientOrderId));
      } else {
        const trade = await tx.select({ id: schema.trades.id }).from(schema.trades).where(eq(schema.trades.trade_code, parsed.tradeCode)).limit(1);
        await tx.insert(schema.orders).values({
          ...fields, client_order_id: o.clientOrderId, trade_id: trade[0]?.id ?? null, side: o.side, qty: o.qty, type: o.type,
          purpose: parsed.kind === "B" ? "entry" : parsed.kind === "S" ? "exit" : "stop", time_in_force: o.timeInForce, stop_price: o.stopPrice,
        });
      }
    }

    // 1b. Settle trades from their orders (spec 13.3 rules 2 and 4). Only transition() moves a trade.
    for (const t of await tx.select().from(schema.trades).where(inArray(schema.trades.status, ["submitted", "closing"]))) {
      await settleTrade(tx as unknown as DbOrTx, t, recent, now);
    }

    // 2. Positions: compare with open trades. Alpaca wins; nothing is sold.
    const trades = await tx.select().from(schema.trades).where(inArray(schema.trades.status, [...TRACKED_TRADE_STATUSES]));
    const byTicker = new Map(trades.map((t) => [t.ticker, t]));
    const held = new Set(positions.map((p) => p.symbol));
    for (const t of trades) {
      if (t.status === "open" && !held.has(t.ticker)) {
        const stop = filledStop(recent, t.trade_code);
        if (stop) { // the GTC stop sold it while we were off: close the trade as stop_loss
          await closeTradeFromFilledStop(tx as unknown as DbOrTx, t.id, { price: stop.filledAvgPrice!, qty: stop.filledQty, at: stop.filledAt ?? now, entryPrice: t.entry_price });
          await flag("reconcile_closed_by_stop", t.ticker, `trade=${t.trade_code} closed: stop order filled at the broker`, "low");
          continue;
        }
        out.push({ kind: "position_missing", symbol: t.ticker, tradeId: t.id, tradeCode: t.trade_code });
        await flag("reconcile_position_missing", t.ticker, `trade=${t.trade_code} open in database, no position at alpaca and no filled stop; exit may have filled`);
      }
    }
    for (const p of positions) {
      const t = byTicker.get(p.symbol);
      if (p.side === "short" || p.qty < 0 || !Number.isInteger(p.qty)) {
        out.push({ kind: "short_or_fractional_position", symbol: p.symbol, qty: p.qty });
        await flag("reconcile_short_or_fractional", p.symbol, `qty=${p.qty}`);
      }
      if (!t) {
        out.push({ kind: "untracked_position", symbol: p.symbol, qty: p.qty });
        await flag("reconcile_untracked_position", p.symbol, `qty=${p.qty} not sold: no news event or written reason`);
      } else if (t.status !== "submitted" && t.entry_qty !== null && t.entry_qty !== p.qty && !hasSellFills(recent, t.trade_code)) {
        out.push({ kind: "quantity_mismatch", symbol: p.symbol, tradeId: t.id, dbQty: t.entry_qty, alpacaQty: p.qty });
        await flag("reconcile_quantity_mismatch", p.symbol, `trade=${t.trade_code} database=${t.entry_qty} alpaca=${p.qty}`);
        if (p.side === "long" && p.qty > 0 && Number.isInteger(p.qty)) await tx.update(schema.trades).set({ entry_qty: p.qty, updated_at: now }).where(eq(schema.trades.id, t.id));
      }
    }

    // 3. Snapshot of what Alpaca says right now.
    const positionsValue = positions.reduce((s, p) => s + p.marketValue, 0);
    const difference = account.cash + positionsValue - account.equity;
    if (Math.abs(difference) > TOLERANCE) out.push({ kind: "equity_mismatch", difference });
    await tx.insert(schema.portfolio_snapshots).values({
      taken_at: now, equity: account.equity, cash: account.cash, positions_value: positionsValue,
      positions: positions.map((p) => ({ symbol: p.symbol, qty: p.qty, avgEntryPrice: p.avgEntryPrice, marketValue: p.marketValue, currentPrice: p.currentPrice })),
    });
    return out;
  });

  return {
    status: "fresh",
    buysAllowed: account.status === "ACTIVE" && !account.tradingBlocked && !account.accountBlocked,
    account, positions, openOrders: recent.filter((o) => !FINAL_ORDER_STATUSES.includes(o.status)), freshAt: now, discrepancies,
  };
}

type TradeRow = typeof schema.trades.$inferSelect;
const byClientId = (orders: BrokerOrder[], id: string | null) => (id ? orders.find((o) => o.clientOrderId === id) : undefined);

/** submitted -> open / rejected / cancelled from the buy; closing -> closed once the sell is fully filled. */
async function settleTrade(tx: DbOrTx, t: TradeRow, orders: BrokerOrder[], now: Date): Promise<void> {
  if (t.status === "submitted") {
    const buy = byClientId(orders, t.entry_client_order_id);
    if (!buy || !FINAL_ORDER_STATUSES.includes(buy.status)) return;
    const reason = `buy order ${buy.clientOrderId} ${buy.status} at the broker`;
    if (buy.filledQty > 0 && buy.filledAvgPrice !== null) { // filled (or ended with a partial fill: the shares are held)
      await transition(tx, "trade", t.id, "open", {
        from: "submitted", reason, at: now,
        patch: { entry_qty: buy.filledQty, entry_price: buy.filledAvgPrice, entry_at: buy.filledAt ?? now, updated_at: now },
      });
    } else {
      await transition(tx, "trade", t.id, buy.status === "rejected" ? "rejected" : "cancelled", { from: "submitted", reason, at: now, patch: { updated_at: now } });
    }
  } else if (t.status === "closing") {
    const sell = byClientId(orders, t.exit_client_order_id);
    if (!sell || sell.status !== "filled" || sell.filledQty === 0 || sell.filledQty !== sell.qty || sell.filledAvgPrice === null) return;
    const at = sell.filledAt ?? now;
    const pnl = t.entry_price == null ? null : (sell.filledAvgPrice - t.entry_price) * sell.filledQty;
    await transition(tx, "trade", t.id, "closed", {
      from: "closing", reason: `${t.exit_reason_code ?? "exit"}: sell order ${sell.clientOrderId} filled at the broker`, at,
      patch: {
        exit_price: sell.filledAvgPrice, exit_qty: sell.filledQty, exit_at: at,
        pnl_usd: pnl, pnl_pct: pnl == null || !t.entry_price ? null : (pnl / (t.entry_price * sell.filledQty)) * 100, updated_at: at,
      },
    });
  }
}

/** Sell or stop fills for this trade explain a lower position (an exit in progress), so no mismatch flag. */
function hasSellFills(orders: BrokerOrder[], tradeCode: string): boolean {
  return orders.some((o) => {
    const id = parseClientOrderId(o.clientOrderId);
    return id?.tradeCode === tradeCode && id.kind !== "B" && o.filledQty > 0;
  });
}

function filledStop(orders: BrokerOrder[], tradeCode: string): BrokerOrder | undefined {
  return orders.find((o) => parseClientOrderId(o.clientOrderId)?.kind === "STP"
    && parseClientOrderId(o.clientOrderId)?.tradeCode === tradeCode && o.status === "filled" && o.filledQty > 0 && o.filledAvgPrice !== null);
}
