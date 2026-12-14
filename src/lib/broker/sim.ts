// SimBroker: a deterministic stand-in for Alpaca paper (spec Part 7.3, R26). It never touches the network,
// the environment or the machine clock: time comes from the injected Clock, prices from setPrice().
//
// Behaviour copied from Alpaca on purpose, so a bug in our code cannot hide (docs/VERIFIED_FACTS.md):
// - A buy larger than cash is ACCEPTED while it fits buying power (margin multiplier 2). Cash goes negative.
//   `cashOnly: true` switches that off for tests that need a strict account.
// - placeOrder answers before the fill (status new, or accepted when the market is closed). The fill happens
//   on the next call (any method, or settle()), like Alpaca's asynchronous fills.
// - Open orders reserve shares: a sell above (position - open sell orders) is refused (403).
// - Wash-trade rule: an order is refused while an order on the other side of the same symbol is open (403).
// - Day orders expire at the close of their session; GTC orders stay. Stops fill at the market price after
//   the trigger (a gap down fills at the gap price, not the stop price).
// - Partial fills: scripted (planPartialFill) or random with a seed (partialFillProbability).
import { isOpenAt, tradingDateNY } from "@/lib/market/calendar";
import { FIXTURE_CALENDAR } from "@/lib/market/fixtures";
import type { Clock, IsoDate, TradingDay } from "@/lib/market/types";
import { assertIdMatchesKind } from "./order-ids";
import { DUPLICATE_CLIENT_ORDER_ID, orderSubmitError } from "./submit";
import {
  ConfigError, errorFromHttpStatus, FINAL_ORDER_STATUSES, NotFoundError, OrderOutcomeUnknownError, RefusedError, TimeoutError,
  type Account, type Asset, type BrokerAdapter, type BrokerOrder, type DailyBar, type GatedOrder, type ListOrdersFilter, type MarketClock,
  type OrderStatus, type Position, type Quote,
} from "./types";

export type SimMethod =
  | "getAccount" | "getPositions" | "getClock" | "getCalendar" | "getAsset" | "getLatestPrices" | "getDailyBars"
  | "placeOrder" | "getOrderByClientId" | "cancelOrder" | "listOrders";
/** "timeout_after_accept" and "timeout_before_accept" apply to placeOrder. A number is an HTTP status (429, 503, 403 ...). */
export type SimFault = "timeout" | "timeout_after_accept" | "timeout_before_accept" | number;

export interface SimOptions {
  clock: Clock;
  calendar?: readonly TradingDay[];
  startingCash?: number; // default 100000
  prices?: Record<string, number>;
  seed?: number; // for random partial fills
  partialFillProbability?: number; // 0 to 1; default 0
  cashOnly?: boolean;
  marginMultiplier?: number; // default 2 (Reg T overnight)
}

interface SimOrder {
  id: string; clientOrderId: string; symbol: string; side: "buy" | "sell"; type: "market" | "stop"; timeInForce: "day" | "gtc";
  qty: number; filledQty: number; fillCents: number; stopCents: number | null; status: OrderStatus;
  submittedAt: Date; filledAt: Date | null; session: TradingDay | null; held: boolean;
}
interface SimPosition { qty: number; costCents: number }
interface Price { cents: number; at: Date }

const cents = (usd: number) => Math.round(usd * 100);
const usd = (c: number) => c / 100;
const isFinal = (o: SimOrder) => FINAL_ORDER_STATUSES.includes(o.status);

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class SimBroker implements BrokerAdapter {
  readonly kind = "sim" as const;
  readonly #opts: SimOptions;
  readonly #calendar: readonly TradingDay[];
  #cashCents = 0;
  #realizedCents = 0;
  #seq = 0;
  #rng: () => number = () => 0;
  #orders: SimOrder[] = [];
  #positions = new Map<string, SimPosition>();
  #prices = new Map<string, Price>();
  #halted = new Set<string>();
  #bars = new Map<string, DailyBar[]>();
  #faults: { method: SimMethod | "any"; fault: SimFault; times: number }[] = [];
  #partialPlan: number[] = [];
  #status = { status: "ACTIVE", tradingBlocked: false, accountBlocked: false };

  constructor(opts: SimOptions) {
    this.#opts = opts;
    this.#calendar = opts.calendar ?? FIXTURE_CALENDAR;
    this.reset();
  }

  /** Back to the starting account: no orders, no positions, starting cash and prices, faults cleared. */
  reset(): void {
    this.#cashCents = cents(this.#opts.startingCash ?? 100_000);
    this.#realizedCents = 0;
    this.#seq = 0;
    this.#rng = mulberry32(this.#opts.seed ?? 1);
    this.#orders = [];
    this.#positions = new Map();
    this.#halted = new Set();
    this.#bars = new Map();
    this.#faults = [];
    this.#partialPlan = [];
    this.#status = { status: "ACTIVE", tradingBlocked: false, accountBlocked: false };
    this.#prices = new Map();
    for (const [s, p] of Object.entries(this.#opts.prices ?? {})) this.setPrice(s, p);
  }

  // ---------- test controls ----------

  setPrice(symbol: string, price: number, at: Date = this.#opts.clock.now()): void {
    if (!Number.isFinite(price) || price <= 0) throw new RangeError("price must be above zero");
    this.#prices.set(symbol, { cents: cents(price), at });
    this.settle();
  }
  /** Fixture bars for getDailyBars, oldest first. Without them the sim returns flat bars at the current price. */
  setDailyBars(symbol: string, bars: DailyBar[]): void { this.#bars.set(symbol, bars); }
  setHalted(symbol: string, halted = true): void {
    if (halted) this.#halted.add(symbol); else this.#halted.delete(symbol);
  }
  setAccountStatus(status: string, blocked = false): void { this.#status = { status, tradingBlocked: blocked, accountBlocked: false }; }
  /** The next `times` calls of `method` fail with `fault`. */
  failNext(method: SimMethod | "any", fault: SimFault, times = 1): void { this.#faults.push({ method, fault, times }); }
  /** The next fill event fills only `qty` shares and the order then waits (partially_filled) until fillRemaining(). */
  planPartialFill(qty: number): void { this.#partialPlan.push(qty); }
  fillRemaining(clientOrderId: string): void {
    const o = this.#orders.find((x) => x.clientOrderId === clientOrderId);
    if (o) { o.held = false; this.settle(); }
  }
  /** What an Alpaca margin account would show as buying power (not part of the Account type on purpose). */
  buyingPower(): number {
    const equity = this.#equityCents();
    return usd(Math.max(0, (this.#opts.marginMultiplier ?? 2) * equity - this.#positionsValueCents() - this.#openBuyCents()));
  }
  /** Gain on closed sells, in dollars. */
  realizedPnl(): number { return usd(this.#realizedCents); }

  // ---------- fills ----------

  /** Applies everything that is due at the clock's time: expiry, then fills and stop triggers. */
  settle(): void {
    const now = this.#opts.clock.now();
    const open = isOpenAt(this.#calendar, now);
    for (const o of this.#orders) {
      if (isFinal(o)) continue;
      if (o.timeInForce === "day" && o.session && now >= o.session.closeUtc) { o.status = "expired"; continue; }
      if (!open || o.held || this.#halted.has(o.symbol)) continue;
      const px = this.#prices.get(o.symbol);
      if (!px) continue;
      if (o.type === "stop" && !(px.cents <= (o.stopCents ?? -1))) continue;
      this.#fill(o, this.#chunk(o), px.cents, now);
    }
  }

  #chunk(o: SimOrder): number {
    const left = o.qty - o.filledQty;
    const planned = this.#partialPlan.shift();
    if (planned !== undefined && planned < left) { o.held = true; return Math.max(1, planned); }
    if (left > 1 && this.#rng() < (this.#opts.partialFillProbability ?? 0)) return Math.max(1, Math.floor(left * (0.1 + 0.8 * this.#rng())));
    return left;
  }

  #fill(o: SimOrder, qty: number, priceCents: number, now: Date): void {
    const pos = this.#positions.get(o.symbol) ?? { qty: 0, costCents: 0 };
    if (o.side === "buy") {
      pos.qty += qty;
      pos.costCents += qty * priceCents;
      this.#cashCents -= qty * priceCents;
    } else {
      const basis = qty === pos.qty ? pos.costCents : Math.round((pos.costCents * qty) / pos.qty);
      this.#realizedCents += qty * priceCents - basis;
      pos.qty -= qty;
      pos.costCents -= basis;
      this.#cashCents += qty * priceCents;
    }
    if (pos.qty === 0) this.#positions.delete(o.symbol); else this.#positions.set(o.symbol, pos);
    o.filledQty += qty;
    o.fillCents += qty * priceCents;
    o.status = o.filledQty === o.qty ? "filled" : "partially_filled";
    if (o.status === "filled") o.filledAt = now;
  }

  // ---------- account helpers ----------

  #positionsValueCents(): number {
    let sum = 0;
    for (const [s, p] of this.#positions) sum += p.qty * (this.#prices.get(s)?.cents ?? Math.round(p.costCents / p.qty));
    return sum;
  }
  #equityCents = () => this.#cashCents + this.#positionsValueCents();
  #openBuyCents(): number {
    return this.#orders.filter((o) => !isFinal(o) && o.side === "buy")
      .reduce((s, o) => s + (o.qty - o.filledQty) * (this.#prices.get(o.symbol)?.cents ?? 0), 0);
  }
  #reserved(symbol: string): number {
    return this.#orders.filter((o) => !isFinal(o) && o.side === "sell" && o.symbol === symbol).reduce((s, o) => s + o.qty - o.filledQty, 0);
  }

  // ---------- faults ----------

  #fault(method: SimMethod): SimFault | null {
    const f = this.#faults.find((x) => x.times > 0 && (x.method === method || x.method === "any"));
    if (!f) return null;
    f.times -= 1;
    return f.fault;
  }
  #throwRead(fault: SimFault): never {
    if (typeof fault === "number") throw errorFromHttpStatus("alpaca", fault);
    throw new TimeoutError("alpaca", "Simulated timeout.", { code: "ALPACA_TIMEOUT" });
  }
  #begin(method: SimMethod): void {
    const f = this.#fault(method);
    if (f !== null) this.#throwRead(f);
    this.settle();
  }

  // ---------- BrokerAdapter: reads ----------

  async getAccount(): Promise<Account> {
    this.#begin("getAccount");
    return { cash: usd(this.#cashCents), equity: usd(this.#equityCents()), ...this.#status, fetchedAt: this.#opts.clock.now() };
  }

  async getPositions(): Promise<Position[]> {
    this.#begin("getPositions");
    const fetchedAt = this.#opts.clock.now();
    return [...this.#positions].map(([symbol, p]) => {
      const px = this.#prices.get(symbol)?.cents ?? Math.round(p.costCents / p.qty);
      return { symbol, side: "long" as const, qty: p.qty, avgEntryPrice: p.costCents / p.qty / 100, marketValue: usd(p.qty * px), currentPrice: usd(px), fetchedAt };
    });
  }

  async getClock(): Promise<MarketClock> {
    this.#begin("getClock");
    const now = this.#opts.clock.now();
    const open = isOpenAt(this.#calendar, now);
    const nextSession = this.#calendar.find((d) => d.openUtc > now);
    const current = this.#calendar.find((d) => d.openUtc <= now && now < d.closeUtc);
    const nextClose = open ? current?.closeUtc : nextSession?.closeUtc;
    if (!nextSession || !nextClose) throw new ConfigError("config", "Simulation calendar ends before the next session.", { code: "CALENDAR_RANGE" });
    return { timestamp: now, isOpen: open, nextOpen: nextSession.openUtc, nextClose };
  }

  async getCalendar(from: IsoDate, to: IsoDate): Promise<TradingDay[]> {
    this.#begin("getCalendar");
    return this.#calendar.filter((d) => d.date >= from && d.date <= to);
  }

  async getAsset(symbol: string): Promise<Asset | null> {
    this.#begin("getAsset");
    if (!this.#prices.has(symbol)) return null;
    return { symbol, name: symbol, exchange: "SIM", assetClass: "us_equity", tradable: !this.#halted.has(symbol), status: "active" };
  }

  async getLatestPrices(symbols: string[]): Promise<Record<string, Quote>> {
    this.#begin("getLatestPrices");
    const out: Record<string, Quote> = {};
    for (const s of symbols) { const p = this.#prices.get(s); if (p) out[s] = { symbol: s, price: usd(p.cents), at: p.at }; }
    return out;
  }

  async getDailyBars(symbols: string[], days: number): Promise<Record<string, DailyBar[]>> {
    this.#begin("getDailyBars");
    const today = tradingDateNY(this.#opts.clock.now());
    const past = this.#calendar.map((d) => d.date).filter((d) => d < today).slice(-days);
    const out: Record<string, DailyBar[]> = {};
    for (const s of symbols) {
      const fixture = this.#bars.get(s);
      const p = this.#prices.get(s);
      if (fixture) out[s] = fixture.slice(-days);
      else if (p) out[s] = past.map((date) => ({ date, open: usd(p.cents), high: usd(p.cents), low: usd(p.cents), close: usd(p.cents), volume: 1_000_000 }));
    }
    return out;
  }

  async getOrderByClientId(clientOrderId: string): Promise<BrokerOrder | null> {
    this.#begin("getOrderByClientId");
    const o = this.#orders.find((x) => x.clientOrderId === clientOrderId);
    return o ? this.#view(o) : null;
  }

  async listOrders(filter: ListOrdersFilter): Promise<BrokerOrder[]> {
    this.#begin("listOrders");
    return this.#orders
      .filter((o) => filter.status === "all" || (filter.status === "open") === !isFinal(o))
      .filter((o) => !filter.after || o.submittedAt > filter.after)
      .filter((o) => !filter.symbols || filter.symbols.includes(o.symbol))
      .map((o) => this.#view(o))
      .reverse()
      .slice(0, filter.limit);
  }

  // ---------- BrokerAdapter: orders ----------

  /** ONLY the single order gate (src/lib/safety, Step 3) may call this. Sends once; never retries. */
  async placeOrder(order: GatedOrder): Promise<BrokerOrder> {
    const fault = this.#fault("placeOrder");
    if (fault === "timeout" || fault === "timeout_before_accept") throw this.#lost();
    if (typeof fault === "number") throw orderSubmitError("alpaca", fault);
    this.settle();
    const o = this.#accept(order);
    if (fault === "timeout_after_accept") throw this.#lost();
    return this.#view(o);
  }

  #lost() {
    return new OrderOutcomeUnknownError("alpaca", "Simulated lost reply; the order may exist.", { code: "ALPACA_ORDER_OUTCOME_UNKNOWN" });
  }

  #refuse(code: string, message: string, status = 403): never {
    throw new RefusedError("alpaca", message, { code, safeDetail: { httpStatus: status } });
  }

  #accept(order: GatedOrder): SimOrder {
    assertIdMatchesKind(order);
    if (!Number.isInteger(order.qty) || order.qty < 1) this.#refuse("SIM_BAD_QTY", "Whole shares only.", 422);
    if (this.#orders.some((x) => x.clientOrderId === order.clientOrderId)) {
      this.#refuse(DUPLICATE_CLIENT_ORDER_ID, "client_order_id must be unique.", 422);
    }
    const px = this.#prices.get(order.symbol);
    if (!px || this.#halted.has(order.symbol)) this.#refuse("SIM_NOT_TRADABLE", "Symbol is unknown or halted.", 422);
    const side = order.kind === "entry_buy" ? "buy" : "sell";
    if (this.#orders.some((x) => !isFinal(x) && x.symbol === order.symbol && x.side !== side)) {
      this.#refuse("SIM_WASH_TRADE", "Potential wash trade detected.");
    }
    if (side === "buy") {
      const cost = order.qty * px.cents;
      const room = this.#opts.cashOnly ? this.#cashCents - this.#openBuyCents() : cents(this.buyingPower());
      if (cost > room) this.#refuse("SIM_INSUFFICIENT_FUNDS", "Insufficient buying power.");
    } else {
      const free = (this.#positions.get(order.symbol)?.qty ?? 0) - this.#reserved(order.symbol);
      if (order.qty > free) this.#refuse("SIM_INSUFFICIENT_QTY", "Insufficient qty available for order.");
    }
    if (order.kind === "protective_stop" && !(order.stopPrice > 0)) this.#refuse("SIM_BAD_STOP", "Stop price must be above zero.", 422);
    const now = this.#opts.clock.now();
    const open = isOpenAt(this.#calendar, now);
    const session = this.#calendar.find((d) => d.closeUtc > now) ?? null;
    const o: SimOrder = {
      id: `sim-${++this.#seq}`, clientOrderId: order.clientOrderId, symbol: order.symbol, side,
      type: order.type, timeInForce: order.timeInForce, qty: order.qty, filledQty: 0, fillCents: 0,
      stopCents: order.kind === "protective_stop" ? cents(order.stopPrice) : null, status: open ? "new" : "accepted",
      submittedAt: now, filledAt: null, session, held: false,
    };
    this.#orders.push(o);
    return o;
  }

  async cancelOrder(brokerOrderId: string): Promise<void> {
    this.#begin("cancelOrder");
    const o = this.#orders.find((x) => x.id === brokerOrderId);
    if (!o) throw new NotFoundError("alpaca", "No such order.", { code: "ALPACA_HTTP_404", safeDetail: { httpStatus: 404 } });
    if (!isFinal(o)) o.status = "canceled";
  }

  #view(o: SimOrder): BrokerOrder {
    return {
      brokerOrderId: o.id, clientOrderId: o.clientOrderId, symbol: o.symbol, side: o.side, type: o.type,
      timeInForce: o.timeInForce, qty: o.qty, filledQty: o.filledQty,
      filledAvgPrice: o.filledQty > 0 ? Math.round((o.fillCents / o.filledQty) * 100) / 10_000 : null,
      stopPrice: o.stopCents === null ? null : usd(o.stopCents), status: o.status, submittedAt: o.submittedAt, filledAt: o.filledAt,
    };
  }
}
