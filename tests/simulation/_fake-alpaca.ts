// QA helper (not a test). A small stateful pretend Alpaca paper server, used as a `fetch` replacement.
// It keeps real state (cash, positions, orders), so a test can count how many orders the server really holds.
// It follows the behaviour recorded in docs/VERIFIED_FACTS.md rows 33 to 49 (margin account: a buy above cash is
// accepted while it fits buying power; open orders reserve shares; wash-trade refusal; a duplicate client order ID
// is a 422 naming client_order_id; 404 for an unknown order). It is NOT the real Alpaca.
import type { Clock } from "@/lib/market/types";
import { FIXTURE_CALENDAR } from "@/lib/market/fixtures";

type Ord = {
  id: string; client_order_id: string; symbol: string; side: "buy" | "sell"; type: "market" | "stop"; time_in_force: string;
  qty: number; filled_qty: number; fill_cents: number; stop_cents: number | null; status: string; submitted_at: string; filled_at: string | null;
};
type Fault = { match: RegExp; status: number; times: number };

const cents = (x: number) => Math.round(x * 100);
const NY_CLOSE = (date: string) => (["2026-12-24", "2026-11-27"].includes(date) ? "13:00" : "16:00");
const offset = (date: string) => (date >= "2027-03-14" ? "-04:00" : "-05:00"); // pilot period is winter time

export class FakeAlpaca {
  cashCents = 10_000_000;
  positions = new Map<string, { qty: number; cost: number }>();
  orders: Ord[] = [];
  prices = new Map<string, number>([["AAPL", 5000], ["MSFT", 10000]]);
  postCount = 0;
  requests: { method: string; url: URL; headers: Headers; redirect?: string }[] = [];
  #faults: Fault[] = [];
  #lostReply = 0; // accept and record, then never answer
  #lostRequest = 0; // never record, never answer
  #seq = 0;
  constructor(readonly clock: Clock) {}

  setPrice(symbol: string, price: number) { this.prices.set(symbol, cents(price)); this.settle(); }
  /** The next `times` requests whose "METHOD path" matches fail with this HTTP status. */
  failNext(match: RegExp, status: number, times = 1) { this.#faults.push({ match, status, times }); }
  lostReplyNext() { this.#lostReply++; }
  lostRequestNext() { this.#lostRequest++; }
  get openOrders() { return this.orders.filter((o) => !["filled", "canceled", "expired", "rejected"].includes(o.status)); }

  #isOpen() {
    const now = this.clock.now();
    const date = new Date(now.getTime() - 5 * 3_600_000).toISOString().slice(0, 10); // winter-time New York date, enough for the pilot period
    const d = FIXTURE_CALENDAR.find((x) => x.date === date);
    return !!d && now >= d.openUtc && now < d.closeUtc;
  }
  #positionsValue() { let s = 0; for (const [sym, p] of this.positions) s += p.qty * (this.prices.get(sym) ?? Math.round(p.cost / p.qty)); return s; }
  #equity() { return this.cashCents + this.#positionsValue(); }
  #buyingPower() {
    const open = this.openOrders.filter((o) => o.side === "buy").reduce((s, o) => s + (o.qty - o.filled_qty) * (this.prices.get(o.symbol) ?? 0), 0);
    return Math.max(0, 2 * this.#equity() - this.#positionsValue() - open);
  }
  settle() {
    if (!this.#isOpen()) return;
    for (const o of this.openOrders) {
      const px = this.prices.get(o.symbol);
      if (px === undefined) continue;
      if (o.type === "stop" && !(px <= (o.stop_cents ?? -1))) continue;
      this.#fill(o, o.qty - o.filled_qty, px);
    }
  }
  #fill(o: Ord, qty: number, px: number) {
    const pos = this.positions.get(o.symbol) ?? { qty: 0, cost: 0 };
    if (o.side === "buy") { pos.qty += qty; pos.cost += qty * px; this.cashCents -= qty * px; }
    else { const basis = qty === pos.qty ? pos.cost : Math.round((pos.cost * qty) / pos.qty); pos.qty -= qty; pos.cost -= basis; this.cashCents += qty * px; }
    if (pos.qty === 0) this.positions.delete(o.symbol); else this.positions.set(o.symbol, pos);
    o.filled_qty += qty; o.fill_cents += qty * px; o.status = o.filled_qty === o.qty ? "filled" : "partially_filled";
    if (o.status === "filled") o.filled_at = this.clock.now().toISOString();
  }
  #view(o: Ord) {
    return {
      id: o.id, client_order_id: o.client_order_id, symbol: o.symbol, side: o.side, type: o.type, time_in_force: o.time_in_force,
      qty: String(o.qty), filled_qty: String(o.filled_qty), filled_avg_price: o.filled_qty ? String(o.fill_cents / o.filled_qty / 100) : null,
      stop_price: o.stop_cents === null ? null : String(o.stop_cents / 100), status: o.status, submitted_at: o.submitted_at, filled_at: o.filled_at,
    };
  }
  #json(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }); }
  #err(status: number, code: number, message: string) { return this.#json({ code, message }, status); }
  #hang(init: RequestInit) { return new Promise<Response>((_, rej) => init.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")))); }

  /** Pass as `fetch` to AlpacaBroker. */
  fetch = (async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    this.requests.push({ method, url, headers: new Headers(init.headers), redirect: init.redirect });
    const key = `${method} ${url.pathname}`;
    const f = this.#faults.find((x) => x.times > 0 && x.match.test(key));
    if (f) { f.times--; return this.#err(f.status, f.status * 10000, "injected fault"); }
    this.settle();
    const path = url.pathname;
    if (method === "GET" && path === "/v2/account") {
      return this.#json({ status: "ACTIVE", cash: String(this.cashCents / 100), equity: String(this.#equity() / 100), buying_power: String(this.#buyingPower() / 100), trading_blocked: false, account_blocked: false });
    }
    if (method === "GET" && path === "/v2/positions") {
      return this.#json([...this.positions].map(([symbol, p]) => {
        const px = this.prices.get(symbol) ?? Math.round(p.cost / p.qty);
        return { symbol, side: "long", qty: String(p.qty), avg_entry_price: String(p.cost / p.qty / 100), market_value: String((p.qty * px) / 100), current_price: String(px / 100) };
      }));
    }
    if (method === "GET" && path === "/v2/clock") {
      const now = this.clock.now();
      const open = this.#isOpen();
      const next = FIXTURE_CALENDAR.find((d) => d.openUtc > now)!;
      const cur = FIXTURE_CALENDAR.find((d) => d.openUtc <= now && now < d.closeUtc);
      return this.#json({ timestamp: now.toISOString(), is_open: open, next_open: next.openUtc.toISOString(), next_close: (open ? cur! : next).closeUtc.toISOString() });
    }
    if (method === "GET" && path === "/v2/calendar") {
      const s = url.searchParams.get("start")!, e = url.searchParams.get("end")!;
      return this.#json(FIXTURE_CALENDAR.filter((d) => d.date >= s && d.date <= e).map((d) => ({ date: d.date, open: "09:30", close: NY_CLOSE(d.date), session_open: "0400", session_close: "2000", settlement_date: d.date })));
    }
    const asset = /^\/v2\/assets\/(.+)$/.exec(path);
    if (method === "GET" && asset) {
      const sym = decodeURIComponent(asset[1]);
      return this.prices.has(sym) ? this.#json({ symbol: sym, name: sym, exchange: "NASDAQ", class: "us_equity", tradable: true, status: "active" }) : this.#err(404, 40410000, "asset not found");
    }
    if (method === "GET" && path === "/v2/stocks/trades/latest") {
      const out: Record<string, unknown> = {};
      for (const s of (url.searchParams.get("symbols") ?? "").split(",")) if (this.prices.has(s)) out[s] = { p: this.prices.get(s)! / 100, t: this.clock.now().toISOString() };
      return this.#json({ trades: out });
    }
    if (method === "GET" && path === "/v2/orders:by_client_order_id") {
      const o = this.orders.find((x) => x.client_order_id === url.searchParams.get("client_order_id"));
      return o ? this.#json(this.#view(o)) : this.#err(404, 40410000, "order not found");
    }
    if (method === "GET" && path === "/v2/orders") {
      const st = url.searchParams.get("status") ?? "open";
      const list = this.orders.filter((o) => st === "all" || (st === "open") === this.openOrders.includes(o));
      return this.#json([...list].reverse().map((o) => this.#view(o)));
    }
    const one = /^\/v2\/orders\/([^/]+)$/.exec(path);
    if (one && method === "GET") {
      const o = this.orders.find((x) => x.id === one[1]);
      return o ? this.#json(this.#view(o)) : this.#err(404, 40410000, "order not found");
    }
    if (one && method === "DELETE") {
      const o = this.orders.find((x) => x.id === one[1]);
      if (!o) return this.#err(404, 40410000, "order not found");
      if (!this.openOrders.includes(o)) return this.#err(422, 42210000, "order is not cancelable");
      o.status = "canceled";
      return new Response(null, { status: 204 });
    }
    if (method === "POST" && path === "/v2/orders") {
      this.postCount++;
      if (this.#lostRequest > 0) { this.#lostRequest--; return this.#hang(init); }
      const b = JSON.parse(String(init.body));
      const qty = Number(b.qty);
      if (this.orders.some((o) => o.client_order_id === b.client_order_id)) return this.#err(422, 40010001, "client_order_id must be unique");
      if (!Number.isInteger(qty) || qty < 1) return this.#err(422, 42210000, "qty must be a whole number");
      const px = this.prices.get(b.symbol);
      if (px === undefined) return this.#err(422, 42210000, "asset is not tradable");
      if (this.openOrders.some((o) => o.symbol === b.symbol && o.side !== b.side)) return this.#err(403, 40310000, "potential wash trade detected");
      if (b.side === "buy" && qty * px > this.#buyingPower()) return this.#err(403, 40310000, "insufficient buying power");
      if (b.side === "sell") {
        const reserved = this.openOrders.filter((o) => o.side === "sell" && o.symbol === b.symbol).reduce((s, o) => s + o.qty - o.filled_qty, 0);
        if (qty > (this.positions.get(b.symbol)?.qty ?? 0) - reserved) return this.#err(403, 40310000, "insufficient qty available for order");
      }
      const o: Ord = {
        id: `fake-${++this.#seq}`, client_order_id: b.client_order_id, symbol: b.symbol, side: b.side, type: b.type, time_in_force: b.time_in_force,
        qty, filled_qty: 0, fill_cents: 0, stop_cents: b.stop_price ? cents(Number(b.stop_price)) : null, status: this.#isOpen() ? "new" : "accepted",
        submitted_at: this.clock.now().toISOString(), filled_at: null,
      };
      this.orders.push(o);
      if (this.#lostReply > 0) { this.#lostReply--; return this.#hang(init); }
      return this.#json(this.#view(o));
    }
    return this.#err(404, 40410000, `no such route ${key}`);
  }) as unknown as typeof fetch;

  /** Alpaca returns offsets; kept here so a test can build the pilot-week clock reply by hand if needed. */
  static offsetFor = offset;
}
