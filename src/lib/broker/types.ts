// BrokerAdapter contract (spec Part 6.2, 7.5, 8.3, 8.4; docs/ARCHITECTURE.md section 3.3).
// Implementations: AlpacaBroker (paper only) and SimBroker, by the backend-engineer.
// Alpaca field names below were read in the Alpaca API reference on 12 Dec 2026 (docs/VERIFIED_FACTS.md).
import { z } from "zod";
import type { IsoDate, TradingDay } from "@/lib/market/types";

export type { TradingDay } from "@/lib/market/types";
// Every adapter method throws only these typed errors (Part 7.7).
export * from "@/lib/safety/errors";

// ---------- domain types (numbers already parsed; Alpaca sends money and quantities as strings) ----------

/** Deliberately has NO buying-power field: buying power includes borrowing (8.3 check 6, K5). Use `cash`. */
export interface Account {
  cash: number;
  equity: number;
  status: string; // Alpaca AccountStatus, e.g. "ACTIVE"
  tradingBlocked: boolean; // trading_blocked OR trade_suspended_by_user
  accountBlocked: boolean;
  fetchedAt: Date; // set by the adapter from Clock; the 2-minute freshness rule (8.4a) reads it
}

/** Long only. A short side or negative qty is an alert in reconcile, never traded on. */
export interface Position {
  symbol: string;
  side: "long" | "short";
  qty: number;
  avgEntryPrice: number;
  marketValue: number;
  currentPrice: number;
  fetchedAt: Date;
}

/** One daily bar (SIP). `date` is the New York session date. */
export interface DailyBar { date: IsoDate; open: number; high: number; low: number; close: number; volume: number }

export interface MarketClock { timestamp: Date; isOpen: boolean; nextOpen: Date; nextClose: Date }

export interface Asset {
  symbol: string;
  name: string;
  exchange: string;
  assetClass: string; // only "us_equity" is tradable for us (D4)
  tradable: boolean;
  status: "active" | "inactive";
}

export interface Quote { symbol: string; price: number; at: Date } // latest trade price

/** Every Alpaca order status (verified list). An unknown future value maps to "other", treated as not final. */
export const ORDER_STATUSES = [
  "new", "partially_filled", "filled", "done_for_day", "canceled", "expired", "replaced", "pending_cancel",
  "pending_replace", "accepted", "pending_new", "accepted_for_bidding", "pending_review", "stopped", "rejected",
  "suspended", "calculated", "held", "other",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
/** No further fills can happen. `done_for_day` is NOT final (a GTC stop comes back next session). */
export const FINAL_ORDER_STATUSES: readonly OrderStatus[] = ["filled", "canceled", "expired", "rejected", "replaced"];

export interface BrokerOrder {
  brokerOrderId: string;
  clientOrderId: string;
  symbol: string;
  side: "buy" | "sell";
  type: "market" | "limit" | "stop" | "stop_limit" | "trailing_stop";
  timeInForce: string;
  qty: number | null; // null only for notional orders, which this system never sends
  filledQty: number;
  filledAvgPrice: number | null;
  stopPrice: number | null;
  status: OrderStatus;
  submittedAt: Date | null;
  filledAt: Date | null;
}

// ---------- the only order shapes the system can send ----------

/** extended_hours is always false; no shorts, margin, options, limit or bracket orders (D4, Part 8.4). */
export type OrderRequest =
  | { kind: "entry_buy"; symbol: string; qty: number; type: "market"; timeInForce: "day"; clientOrderId: string }
  | { kind: "exit_sell"; symbol: string; qty: number; type: "market"; timeInForce: "day"; clientOrderId: string }
  | {
      kind: "protective_stop"; // sell-side stop, placed after the buy fills (approved change to 8.4)
      symbol: string; qty: number; type: "stop"; stopPrice: number; timeInForce: "gtc"; clientOrderId: string;
    };

declare const gateBrand: unique symbol;
/** An OrderRequest that passed the single order gate. Only src/lib/safety (Step 3) may create one. */
export type GatedOrder = OrderRequest & { readonly [gateBrand]: true };

export interface ListOrdersFilter {
  status: "open" | "closed" | "all";
  after?: Date;
  symbols?: string[];
  limit?: number; // adapters page through at most 10 pages (loop cap, ARCHITECTURE section 7)
}

export interface BrokerAdapter {
  readonly kind: "alpaca_paper" | "sim";
  getAccount(): Promise<Account>;
  getPositions(): Promise<Position[]>;
  getClock(): Promise<MarketClock>;
  getCalendar(from: IsoDate, to: IsoDate): Promise<TradingDay[]>;
  getAsset(symbol: string): Promise<Asset | null>; // null = unknown symbol
  getLatestPrices(symbols: string[]): Promise<Record<string, Quote>>; // a missing key = no quote
  /** The last `days` completed daily bars per symbol, oldest first. SIP feed, end = now - 20 min (VERIFIED_FACTS 55). Not for order prices. */
  getDailyBars(symbols: string[], days: number): Promise<Record<string, DailyBar[]>>;

  /**
   * THE ONLY ORDER-SENDING METHOD. It must only be called from src/lib/safety (the single order
   * gate, spec Part 7.5 item 1, built in Step 3). No other code may call it; a test searches the
   * code for any other caller (Part 15.4). A lost reply throws OrderOutcomeUnknownError: look the
   * order up with getOrderByClientId before any new attempt (Part 7.6, the irreversible line).
   */
  placeOrder(order: GatedOrder): Promise<BrokerOrder>;

  getOrderByClientId(clientOrderId: string): Promise<BrokerOrder | null>; // null = no such order
  /** Not an order. Idempotent: an order already final counts as success. */
  cancelOrder(brokerOrderId: string): Promise<void>;
  listOrders(filter: ListOrdersFilter): Promise<BrokerOrder[]>;
}

// ---------- Zod schemas for Alpaca replies (checked at the boundary; numbers parsed once here) ----------

/** Plain decimal string, as Alpaca sends it ("-23140.2"). Anything else fails the shape check. */
const decimal = z.string().trim().regex(/^-?\d+(\.\d+)?$/).transform(Number);
const instant = z.iso.datetime({ offset: true }).transform((s) => new Date(s));
const nullableInstant = instant.nullable().optional().transform((v) => v ?? null);

/** GET /v2/account. Output lacks fetchedAt; the adapter adds it. buying_power is ignored on purpose. */
export const AlpacaAccountSchema = z
  .object({
    cash: decimal,
    equity: decimal,
    status: z.string(),
    trading_blocked: z.boolean(),
    account_blocked: z.boolean(),
    trade_suspended_by_user: z.boolean().optional(),
  })
  .transform((a) => ({
    cash: a.cash,
    equity: a.equity,
    status: a.status,
    tradingBlocked: a.trading_blocked || a.trade_suspended_by_user === true,
    accountBlocked: a.account_blocked,
  }));

/** One item of GET /v2/positions. */
export const AlpacaPositionSchema = z
  .object({
    symbol: z.string(),
    side: z.enum(["long", "short"]),
    qty: decimal,
    avg_entry_price: decimal,
    market_value: decimal,
    current_price: decimal,
  })
  .transform((p) => ({
    symbol: p.symbol,
    side: p.side,
    qty: p.qty,
    avgEntryPrice: p.avg_entry_price,
    marketValue: p.market_value,
    currentPrice: p.current_price,
  }));

/** POST /v2/orders, GET /v2/orders, GET /v2/orders:by_client_order_id. */
export const AlpacaOrderSchema = z
  .object({
    id: z.string(),
    client_order_id: z.string(),
    symbol: z.string(),
    side: z.enum(["buy", "sell"]),
    type: z.enum(["market", "limit", "stop", "stop_limit", "trailing_stop"]),
    time_in_force: z.string(),
    qty: decimal.nullable().optional(),
    filled_qty: decimal,
    filled_avg_price: decimal.nullable().optional(),
    stop_price: decimal.nullable().optional(),
    status: z.enum(ORDER_STATUSES).catch("other"),
    submitted_at: nullableInstant,
    filled_at: nullableInstant,
  })
  .transform(
    (o): BrokerOrder => ({
      brokerOrderId: o.id,
      clientOrderId: o.client_order_id,
      symbol: o.symbol,
      side: o.side,
      type: o.type,
      timeInForce: o.time_in_force,
      qty: o.qty ?? null,
      filledQty: o.filled_qty,
      filledAvgPrice: o.filled_avg_price ?? null,
      stopPrice: o.stop_price ?? null,
      status: o.status,
      submittedAt: o.submitted_at,
      filledAt: o.filled_at,
    }),
  );

/** GET /v2/clock. */
export const AlpacaClockSchema = z
  .object({ timestamp: instant, is_open: z.boolean(), next_open: instant, next_close: instant })
  .transform((c): MarketClock => ({
    timestamp: c.timestamp, isOpen: c.is_open, nextOpen: c.next_open, nextClose: c.next_close,
  }));

/**
 * One item of GET /v2/calendar. Times are "HH:MM" with no zone in the reply; the adapter converts
 * them to UTC as New York local time (zone not stated in the reference; backend-engineer to confirm).
 */
export const AlpacaCalendarDaySchema = z.object({
  date: z.iso.date(),
  open: z.string().regex(/^\d{2}:\d{2}$/),
  close: z.string().regex(/^\d{2}:\d{2}$/),
});

/** GET /v2/assets/{symbol}. */
export const AlpacaAssetSchema = z
  .object({
    symbol: z.string(),
    name: z.string(),
    exchange: z.string(),
    class: z.string(),
    tradable: z.boolean(),
    status: z.string(), // only "active" counts as active
  })
  .transform((a): Asset => ({
    symbol: a.symbol, name: a.name, exchange: a.exchange, assetClass: a.class, tradable: a.tradable,
    status: a.status === "active" ? "active" : "inactive",
  }));

/** GET {data}/v2/stocks/trades/latest?symbols=... -> { trades: { SYM: { p, t, ... } } }. */
export const AlpacaLatestTradesSchema = z.object({
  trades: z.record(z.string(), z.object({ p: z.number().positive(), t: instant })),
});

/** GET {data}/v2/stocks/bars -> { bars: { SYM: [{ t, o, h, l, c, v }] }, next_page_token }. */
export const AlpacaBarsSchema = z.object({
  bars: z.record(z.string(), z.array(z.object({ t: z.string(), o: z.number(), h: z.number(), l: z.number(), c: z.number(), v: z.number() }))).nullable(),
  next_page_token: z.string().nullish(),
});

/** Alpaca error body. `message` may echo the request; log `code` only. */
export const AlpacaErrorSchema = z.object({ code: z.number(), message: z.string() });
