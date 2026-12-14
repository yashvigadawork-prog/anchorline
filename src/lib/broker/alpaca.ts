// AlpacaBroker: paper trading only (spec Part 1 H1, 6.2, 7.7; docs/VERIFIED_FACTS.md).
// - The constructor refuses any address that is not the paper URL (K1). The URL and keys live in # fields,
//   so nothing can swap them afterwards.
// - Keys are read from the environment only and go only into request headers. Errors are built from the
//   HTTP status and Alpaca's numeric `code` only: never the reply text, URL, headers or keys.
// - Redirects are never followed, so a key cannot be sent to another host (K9).
// - placeOrder sends once. After a lost reply the gate calls submitWithLookup (submit.ts), which looks the
//   order up by client order ID before any new send. placeOrder must only be called from src/lib/safety.
import { z } from "zod";
import { assertPaperBroker } from "@/lib/config/env";
import { RETRY_POLICIES, TIMEOUTS_MS, withRetry } from "@/lib/jobs/retry";
import { toTradingDay } from "@/lib/market/calendar";
import type { Clock, IsoDate, TradingDay } from "@/lib/market/types";
import { assertIdMatchesKind } from "./order-ids";
import { DUPLICATE_CLIENT_ORDER_ID, orderSubmitError } from "./submit";
import {
  AlpacaAccountSchema, AlpacaAssetSchema, AlpacaBarsSchema, AlpacaCalendarDaySchema, AlpacaClockSchema, AlpacaErrorSchema,
  AlpacaLatestTradesSchema, AlpacaOrderSchema, AlpacaPositionSchema,
  AppError, ConfigError, errorFromHttpStatus, FINAL_ORDER_STATUSES, NotFoundError, OrderOutcomeUnknownError,
  RateLimitedError, RefusedError, ResponseShapeError, TimeoutError, UpstreamServerError,
  type Account, type Asset, type BrokerAdapter, type BrokerOrder, type DailyBar, type GatedOrder, type ListOrdersFilter,
  type MarketClock, type Position, type Quote,
} from "./types";

type Source = Record<string, string | undefined>;
const DATA_URL = "https://data.alpaca.markets";
const DAY_MS = 24 * 60 * 60 * 1000; // calendar-day span for a bars query only, not trading-day logic
const MAX_PAGES = 10; // loop cap (ARCHITECTURE section 7)
const PAGE_SIZE = 500; // Alpaca's maximum `limit` for orders
const SYMBOL_RE = /^[A-Z][A-Z0-9.-]{0,9}$/;

export interface AlpacaBrokerOptions {
  clock: Clock;
  env?: Source; // defaults to process.env
  fetch?: typeof fetch; // tests pass a mock
  timeoutMs?: number; // per request; default TIMEOUTS_MS.alpaca
}

type Req = { method: "GET" | "POST" | "DELETE"; path: string; query?: Record<string, string>; body?: unknown; data?: boolean; signal?: AbortSignal };

function assertDataUrl(url: string | undefined): void {
  let u: URL | null = null;
  try { u = url ? new URL(url) : null; } catch { u = null; }
  if (!u || u.origin !== DATA_URL || u.username || u.password || (u.pathname !== "/" && u.pathname !== "") || u.search || u.hash) {
    throw new ConfigError("config", `ALPACA_DATA_URL must be ${DATA_URL}. Refusing to start.`);
  }
}

export class AlpacaBroker implements BrokerAdapter {
  readonly kind = "alpaca_paper" as const;
  readonly #base: string;
  readonly #data: string;
  readonly #keyId: string;
  readonly #secret: string;
  readonly #clock: Clock;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;

  constructor(opts: AlpacaBrokerOptions) {
    const env = opts.env ?? process.env;
    if (env.SIMULATION_MODE?.trim() === "true") {
      throw new ConfigError("config", "AlpacaBroker refuses to start while SIMULATION_MODE is true.");
    }
    assertPaperBroker(env.ALPACA_BASE_URL);
    assertDataUrl(env.ALPACA_DATA_URL);
    const keyId = (env.ALPACA_KEY_ID ?? "").trim();
    const secret = (env.ALPACA_SECRET_KEY ?? "").trim();
    if (!keyId || !secret) throw new ConfigError("config", "ALPACA_KEY_ID and ALPACA_SECRET_KEY must be set.");
    this.#base = new URL(env.ALPACA_BASE_URL!).origin; // the same object that passed the check
    this.#data = new URL(env.ALPACA_DATA_URL!).origin;
    this.#keyId = keyId;
    this.#secret = secret;
    this.#clock = opts.clock;
    this.#fetch = opts.fetch ?? fetch;
    this.#timeoutMs = opts.timeoutMs ?? TIMEOUTS_MS.alpaca;
  }

  // ---------- one HTTP call, with timeout and safe errors ----------

  async #call<T>(req: Req, schema: z.ZodType<T> | null): Promise<T> {
    const origin = req.data ? this.#data : this.#base;
    const url = new URL(origin + req.path);
    for (const [k, v] of Object.entries(req.query ?? {})) url.searchParams.set(k, v);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.#timeoutMs);
    if (req.signal?.aborted) ctl.abort(); else req.signal?.addEventListener("abort", () => ctl.abort(), { once: true });
    try {
      const res = await this.#fetch(url, {
        method: req.method,
        redirect: "manual",
        signal: ctl.signal,
        headers: {
          "APCA-API-KEY-ID": this.#keyId,
          "APCA-API-SECRET-KEY": this.#secret,
          accept: "application/json",
          ...(req.body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: req.body === undefined ? undefined : JSON.stringify(req.body),
      });
      if (!res.ok) throw await this.#httpError(res);
      if (schema === null) return undefined as T;
      let json: unknown;
      try { json = await res.json(); } catch (e) {
        if (ctl.signal.aborted) throw e;
        throw new ResponseShapeError("alpaca", "Alpaca reply was not valid JSON.", { code: "ALPACA_BAD_JSON" });
      }
      const parsed = schema.safeParse(json);
      if (!parsed.success) {
        const where = parsed.error.issues.map((i) => i.path.join(".") || "(root)").slice(0, 5).join(", ");
        throw new ResponseShapeError("alpaca", `Alpaca reply failed the shape check at: ${where}.`, { code: "ALPACA_BAD_SHAPE" });
      }
      return parsed.data;
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (ctl.signal.aborted) throw new TimeoutError("alpaca", "Alpaca did not answer in time.", { code: "ALPACA_TIMEOUT" });
      throw new UpstreamServerError("alpaca", "Could not reach Alpaca (network error).", { code: "ALPACA_NETWORK" });
    } finally {
      clearTimeout(timer);
    }
  }

  async #httpError(res: Response): Promise<AppError> {
    let alpacaCode: number | undefined;
    let message = "";
    try {
      const body = AlpacaErrorSchema.safeParse(await res.json());
      if (body.success) { alpacaCode = body.data.code; message = body.data.message; }
    } catch { /* body unreadable: status alone decides */ }
    const safeDetail = alpacaCode === undefined ? undefined : { alpacaCode };
    if (res.status >= 300 && res.status < 400) {
      return new RefusedError("alpaca", "Alpaca answered with a redirect; not followed.", { code: "ALPACA_REDIRECT", safeDetail });
    }
    if (res.status === 429) {
      const wait = Number(res.headers.get("retry-after"));
      const reset = Number(res.headers.get("x-ratelimit-reset")); // unix seconds
      const retryAfterMs = Number.isFinite(wait) && wait > 0 ? wait * 1000
        : Number.isFinite(reset) && reset > 0 ? Math.max(0, reset * 1000 - this.#clock.now().getTime()) : undefined;
      return new RateLimitedError("alpaca", "Alpaca replied HTTP 429 (too busy).", { code: "ALPACA_HTTP_429", safeDetail: { ...safeDetail, httpStatus: 429 }, retryAfterMs });
    }
    // Alpaca does not document the duplicate-ID reply; a 422 that names client_order_id is treated as one.
    const duplicate = res.status === 422 && /client_order_id/i.test(message);
    return errorFromHttpStatus("alpaca", res.status, { safeDetail, code: duplicate ? DUPLICATE_CLIENT_ORDER_ID : undefined });
  }

  readonly #read = <T>(req: Req, schema: z.ZodType<T>) => withRetry(() => this.#call(req, schema), RETRY_POLICIES.alpacaRead, { clock: this.#clock });

  // ---------- reads ----------

  async getAccount(): Promise<Account> {
    const a = await this.#read({ method: "GET", path: "/v2/account" }, AlpacaAccountSchema);
    return { ...a, fetchedAt: this.#clock.now() };
  }

  async getPositions(): Promise<Position[]> {
    const list = await this.#read({ method: "GET", path: "/v2/positions" }, z.array(AlpacaPositionSchema));
    const fetchedAt = this.#clock.now();
    return list.map((p) => ({ ...p, fetchedAt }));
  }

  getClock(): Promise<MarketClock> {
    return this.#read({ method: "GET", path: "/v2/clock" }, AlpacaClockSchema);
  }

  async getCalendar(from: IsoDate, to: IsoDate): Promise<TradingDay[]> {
    const items = await this.#read({ method: "GET", path: "/v2/calendar", query: { start: from, end: to } }, z.array(AlpacaCalendarDaySchema));
    return items.map(toTradingDay).sort((a, b) => a.date.localeCompare(b.date));
  }

  async getAsset(symbol: string): Promise<Asset | null> {
    if (!SYMBOL_RE.test(symbol)) return null;
    try {
      return await this.#read({ method: "GET", path: `/v2/assets/${encodeURIComponent(symbol)}` }, AlpacaAssetSchema);
    } catch (e) {
      if (e instanceof NotFoundError) return null;
      throw e;
    }
  }

  /** Free plan: IEX feed only (docs/VERIFIED_FACTS.md), so the feed is named explicitly. */
  async getLatestPrices(symbols: string[]): Promise<Record<string, Quote>> {
    const wanted = [...new Set(symbols.filter((s) => SYMBOL_RE.test(s)))];
    if (wanted.length === 0) return {};
    const r = await this.#read(
      { method: "GET", path: "/v2/stocks/trades/latest", query: { symbols: wanted.join(","), feed: "iex" }, data: true },
      AlpacaLatestTradesSchema,
    );
    const out: Record<string, Quote> = {};
    for (const s of wanted) if (r.trades[s]) out[s] = { symbol: s, price: r.trades[s].p, at: r.trades[s].t };
    return out;
  }

  /**
   * Free plan: SIP historical bars are allowed only when the window ends 15+ minutes ago, so end = now - 20 min
   * (VERIFIED_FACTS 55). For liquidity and settlement only, never for order prices.
   */
  async getDailyBars(symbols: string[], days: number): Promise<Record<string, DailyBar[]>> {
    const wanted = [...new Set(symbols.filter((s) => SYMBOL_RE.test(s)))];
    const n = Math.min(Math.max(1, Math.floor(days)), 60);
    const out: Record<string, DailyBar[]> = {};
    if (wanted.length === 0) return out;
    const now = this.#clock.now().getTime();
    const end = new Date(now - 20 * 60_000).toISOString();
    const start = new Date(now - (n * 2 + 6) * DAY_MS).toISOString(); // calendar days cover weekends and holidays
    let token: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const query: Record<string, string> = { symbols: wanted.join(","), timeframe: "1Day", start, end, feed: "sip", adjustment: "raw", limit: "10000", sort: "asc" };
      if (token) query.page_token = token;
      const r = await this.#read({ method: "GET", path: "/v2/stocks/bars", query, data: true }, AlpacaBarsSchema);
      for (const [sym, bars] of Object.entries(r.bars ?? {})) {
        (out[sym] ??= []).push(...bars.map((b) => ({ date: b.t.slice(0, 10), open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v })));
      }
      token = r.next_page_token ?? undefined;
      if (!token) break;
    }
    for (const s of Object.keys(out)) out[s] = out[s]!.slice(-n);
    return out;
  }

  /** News for src/lib/news (injected as `getNewsPage`). One try per call; collect.ts owns the retries. */
  getNewsPage = (query: Record<string, string>, signal: AbortSignal): Promise<unknown> =>
    this.#call({ method: "GET", path: "/v1beta1/news", query, data: true, signal }, z.unknown());

  async getOrderByClientId(clientOrderId: string): Promise<BrokerOrder | null> {
    try {
      return await this.#read({ method: "GET", path: "/v2/orders:by_client_order_id", query: { client_order_id: clientOrderId } }, AlpacaOrderSchema);
    } catch (e) {
      if (e instanceof NotFoundError) return null; // a 404 on this lookup means "no such order"
      throw e;
    }
  }

  async listOrders(filter: ListOrdersFilter): Promise<BrokerOrder[]> {
    const out: BrokerOrder[] = [];
    const seen = new Set<string>();
    let until: Date | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const size = Math.min(PAGE_SIZE, (filter.limit ?? Infinity) - out.length);
      if (size <= 0) break;
      const query: Record<string, string> = { status: filter.status, limit: String(size), direction: "desc" };
      if (filter.after) query.after = filter.after.toISOString();
      if (until) query.until = until.toISOString();
      if (filter.symbols?.length) query.symbols = filter.symbols.filter((s) => SYMBOL_RE.test(s)).join(",");
      const batch = await this.#read({ method: "GET", path: "/v2/orders", query }, z.array(AlpacaOrderSchema));
      for (const o of batch) if (!seen.has(o.brokerOrderId)) { seen.add(o.brokerOrderId); out.push(o); }
      const oldest = batch.at(-1)?.submittedAt;
      if (batch.length < size || !oldest) break;
      until = oldest; // exclusive; shortcut: orders with the same millisecond as the page edge could be skipped (not expected at pilot volume)
    }
    return out;
  }

  // ---------- orders ----------

  /** ONLY the single order gate (src/lib/safety, Step 3) may call this. Sends once; never retries. */
  async placeOrder(order: GatedOrder): Promise<BrokerOrder> {
    assertIdMatchesKind(order);
    if (!Number.isInteger(order.qty) || order.qty < 1) {
      throw new RefusedError("alpaca", "Order quantity must be a whole number of shares.", { code: "ALPACA_BAD_QTY" });
    }
    if (!SYMBOL_RE.test(order.symbol)) throw new RefusedError("alpaca", "Order symbol is not valid.", { code: "ALPACA_BAD_SYMBOL" });
    const body = {
      symbol: order.symbol, qty: String(order.qty), side: order.kind === "entry_buy" ? "buy" : "sell", type: order.type,
      time_in_force: order.timeInForce, client_order_id: order.clientOrderId, extended_hours: false,
      ...(order.kind === "protective_stop" ? { stop_price: stopPriceText(order.stopPrice) } : {}),
    };
    try {
      return await this.#call({ method: "POST", path: "/v2/orders", body }, AlpacaOrderSchema);
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      const status = typeof err.safeDetail?.httpStatus === "number" ? err.safeDetail.httpStatus : undefined;
      if (status !== undefined) throw status === 429 ? err : orderSubmitError("alpaca", status, err.code);
      if (err instanceof RefusedError) throw err; // redirect
      // timeout, network drop, unreadable or odd reply: the order may exist
      throw new OrderOutcomeUnknownError("alpaca", "Alpaca order reply was lost; the order may exist.", { code: "ALPACA_ORDER_OUTCOME_UNKNOWN", safeDetail: { cause: err.code } });
    }
  }

  /** Idempotent: an order that is already final counts as cancelled (BrokerAdapter contract). */
  async cancelOrder(brokerOrderId: string): Promise<void> {
    const id = encodeURIComponent(brokerOrderId);
    try {
      await withRetry(() => this.#call({ method: "DELETE", path: `/v2/orders/${id}` }, null), RETRY_POLICIES.exitSubmit, { clock: this.#clock });
    } catch (e) {
      if (!(e instanceof RefusedError || e instanceof NotFoundError)) throw e;
      // 422 = "not cancelable". Fine only if the order is already final.
      const o = await this.#read({ method: "GET", path: `/v2/orders/${id}` }, AlpacaOrderSchema).catch(() => null);
      if (!o || !FINAL_ORDER_STATUSES.includes(o.status)) throw e;
    }
  }
}

/** Stop prices: 2 decimals from $1.00, 4 decimals below (Alpaca sub-penny rule). */
function stopPriceText(price: number): string {
  if (!Number.isFinite(price) || price <= 0) throw new RefusedError("alpaca", "Stop price must be above zero.", { code: "ALPACA_BAD_STOP" });
  return price >= 1 ? price.toFixed(2) : price.toFixed(4);
}
