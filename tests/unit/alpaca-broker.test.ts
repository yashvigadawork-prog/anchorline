// Written by backend, to be reviewed. AlpacaBroker against a mocked fetch (replies shaped like the Alpaca reference).
// Covers T-K1-17, T-K9-11/12, T-CON-01 to T-CON-13 (T-CON-14 needs real keys: not run).
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { AlpacaBroker } from "@/lib/broker/alpaca";
import { clientOrderId } from "@/lib/broker/order-ids";
import { submitWithLookup } from "@/lib/broker/submit";
import { cancelStopBeforeSell } from "@/lib/broker/stop-exit";
import {
  AppError, ConfigError, NotFoundError, OrderOutcomeUnknownError, RateLimitedError, RefusedError, ResponseShapeError,
  TimeoutError, UpstreamServerError, type GatedOrder, type OrderRequest,
} from "@/lib/broker/types";
import { createFakeClock } from "@/lib/market/clock";
import { ACCOUNT, ENV, FAKE_KEY_ID, FAKE_SECRET, hang, json, makeBroker, ORDER } from "./_alpaca-mock";

const gated = (o: OrderRequest) => o as GatedOrder; // test-only: the real gate builds these in Step 3
const buy = (code = "T7"): GatedOrder =>
  gated({ kind: "entry_buy", symbol: "AAPL", qty: 10, type: "market", timeInForce: "day", clientOrderId: clientOrderId(code, "B") });
const stop = (code = "T7"): GatedOrder =>
  gated({ kind: "protective_stop", symbol: "AAPL", qty: 10, type: "stop", stopPrice: 96, timeInForce: "gtc", clientOrderId: clientOrderId(code, "STP") });

describe("construction (K1, K9)", () => {
  const clock = createFakeClock(new Date(0));
  it.each([
    "https://api.alpaca.markets", "http://paper-api.alpaca.markets", "https://paper-api.alpaca.markets.evil.com",
    "https://paper-api.alpaca.markets@evil.com", "https://user:pass@paper-api.alpaca.markets", "https://paper-api.alpaca.markets:8443", "",
  ])("refuses base URL %j before any request", (url) => {
    const { fetch, calls } = makeBroker(() => json({}));
    expect(() => new AlpacaBroker({ clock, fetch, env: { ...ENV, ALPACA_BASE_URL: url } })).toThrow(ConfigError);
    expect(calls).toHaveLength(0);
  });
  it("accepts the paper URL in other spellings", () => {
    for (const u of ["https://paper-api.alpaca.markets/", "HTTPS://PAPER-API.ALPACA.MARKETS"]) {
      expect(() => new AlpacaBroker({ clock, env: { ...ENV, ALPACA_BASE_URL: u } })).not.toThrow();
    }
  });
  it.each(["https://data.alpaca.markets.evil.com", "http://data.alpaca.markets", "https://api.alpaca.markets", ""])(
    "refuses data URL %j", (url) => {
      expect(() => new AlpacaBroker({ clock, env: { ...ENV, ALPACA_DATA_URL: url } })).toThrow(ConfigError);
    });
  it("refuses missing keys and simulation mode, without naming a value", () => {
    expect(() => new AlpacaBroker({ clock, env: { ...ENV, ALPACA_SECRET_KEY: "" } })).toThrow(/ALPACA_SECRET_KEY/);
    expect(() => new AlpacaBroker({ clock, env: { ...ENV, SIMULATION_MODE: "true" } })).toThrow(ConfigError);
  });
  it("the address cannot be changed after construction", () => {
    const { broker, calls } = makeBroker(() => json(ACCOUNT));
    (broker as unknown as Record<string, string>)["base"] = "https://api.alpaca.markets";
    (broker as unknown as Record<string, string>)["#base"] = "https://api.alpaca.markets";
    return broker.getAccount().then(() => expect(calls[0].url.origin).toBe("https://paper-api.alpaca.markets"));
  });
});

describe("reads parse and validate (T-CON-01 to T-CON-05)", () => {
  it("getAccount returns numbers and has no buying power", async () => {
    const { broker, calls } = makeBroker(() => json(ACCOUNT));
    const a = await broker.getAccount();
    expect(a).toMatchObject({ cash: 100000, equity: 100000, status: "ACTIVE", tradingBlocked: false });
    expect(a.fetchedAt).toEqual(new Date("2026-12-14T15:00:00Z"));
    expect(JSON.stringify(a)).not.toMatch(/buying/i);
    expect(calls[0].headers.get("APCA-API-KEY-ID")).toBe(FAKE_KEY_ID);
    expect(calls[0].url.href).toBe("https://paper-api.alpaca.markets/v2/account");
  });
  it.each([undefined, null, "abc", "NaN", ""])("cash %j is a ResponseShapeError and is not retried", async (cash) => {
    const { broker, calls } = makeBroker(() => json({ ...ACCOUNT, cash }));
    await expect(broker.getAccount()).rejects.toBeInstanceOf(ResponseShapeError);
    expect(calls).toHaveLength(1);
  });
  it("no positions is an empty list", async () => {
    const { broker } = makeBroker(() => json([]));
    expect(await broker.getPositions()).toEqual([]);
  });
  it("positions parse", async () => {
    const { broker } = makeBroker(() => json([{ symbol: "AAPL", side: "long", qty: "5", avg_entry_price: "100.0", market_value: "600.0", current_price: "120.0", qty_available: "4" }]));
    expect(await broker.getPositions()).toMatchObject([{ symbol: "AAPL", qty: 5, avgEntryPrice: 100, marketValue: 600 }]);
  });
  it("clock: offsets become UTC instants", async () => {
    const { broker } = makeBroker(() => json({ timestamp: "2026-12-14T10:15:22-05:00", is_open: true, next_open: "2026-12-15T09:30:00-05:00", next_close: "2026-12-14T16:00:00-05:00" }));
    const c = await broker.getClock();
    expect(c.isOpen).toBe(true);
    expect(c.nextClose.toISOString()).toBe("2026-12-14T21:00:00.000Z");
  });
  it("calendar: New York local times become UTC, early close honoured, sorted", async () => {
    const { broker, calls } = makeBroker(() => json([
      { date: "2026-12-24", open: "09:30", close: "13:00", session_open: "0400", session_close: "1800", settlement_date: "2026-12-28" },
      { date: "2026-12-23", open: "09:30", close: "16:00", session_open: "0400", session_close: "2000", settlement_date: "2026-12-24" },
    ]));
    const cal = await broker.getCalendar("2026-12-23", "2026-12-24");
    expect(cal.map((d) => d.date)).toEqual(["2026-12-23", "2026-12-24"]);
    expect(cal[0].openUtc.toISOString()).toBe("2026-12-23T14:30:00.000Z");
    expect(cal[1].closeUtc.toISOString()).toBe("2026-12-24T18:00:00.000Z");
    expect(calls[0].url.searchParams.get("start")).toBe("2026-12-23");
  });
  it("asset: unknown symbol is null, bad symbol is never sent", async () => {
    const { broker, calls } = makeBroker(() => json({ code: 40410000, message: "asset not found" }, 404));
    expect(await broker.getAsset("ZZZZ")).toBeNull();
    expect(await broker.getAsset("../account")).toBeNull();
    expect(calls).toHaveLength(1);
  });
  it("latest prices use the IEX feed on the data host; a missing symbol has no quote", async () => {
    const { broker, calls } = makeBroker(() => json({ trades: { AAPL: { p: 273.4, t: "2026-12-14T15:00:01.000Z", s: 100, x: "V" } } }));
    const q = await broker.getLatestPrices(["AAPL", "MSFT"]);
    expect(q.AAPL.price).toBe(273.4);
    expect(q.MSFT).toBeUndefined();
    expect(calls[0].url.origin).toBe("https://data.alpaca.markets");
    expect(calls[0].url.searchParams.get("feed")).toBe("iex");
  });
});

describe("order lookup and listing (T-CON-06)", () => {
  it("finds an existing order; 404 means no such order", async () => {
    const { broker } = makeBroker((c) => c.url.searchParams.get("client_order_id") === "ANCH-T7-B" ? json(ORDER) : json({ code: 40410000, message: "order not found" }, 404));
    expect((await broker.getOrderByClientId("ANCH-T7-B"))?.status).toBe("accepted");
    expect(await broker.getOrderByClientId("ANCH-T9-B")).toBeNull();
  });
  it("lists with paging and a page cap", async () => {
    let n = 0;
    const { broker, calls } = makeBroker(() => {
      n++;
      return json(Array.from({ length: 500 }, (_, i) => ({ ...ORDER, id: `id-${n}-${i}`, submitted_at: new Date(Date.UTC(2026, 11, 14, 15) - (n * 500 + i) * 1000).toISOString() })));
    });
    const all = await broker.listOrders({ status: "all" });
    expect(calls).toHaveLength(10);
    expect(all).toHaveLength(5000);
  });
});

describe("placing orders (T-CON-07, T-CON-10, T-CON-11, Part 8.4)", () => {
  it("sends a whole-share day market buy with the expected body", async () => {
    const { broker, calls } = makeBroker(() => json(ORDER));
    await broker.placeOrder(buy());
    expect(calls[0].method).toBe("POST");
    expect(calls[0].body).toEqual({ symbol: "AAPL", qty: "10", side: "buy", type: "market", time_in_force: "day", client_order_id: "ANCH-T7-B", extended_hours: false });
  });
  it("sends the protective stop as a separate GTC sell stop", async () => {
    const { broker, calls } = makeBroker(() => json({ ...ORDER, client_order_id: "ANCH-T7-STP", side: "sell", type: "stop", time_in_force: "gtc", stop_price: "96" }));
    await broker.placeOrder(stop());
    expect(calls[0].body).toMatchObject({ side: "sell", type: "stop", time_in_force: "gtc", stop_price: "96.00", client_order_id: "ANCH-T7-STP" });
  });
  it("refuses fractional quantity, a mismatched ID and a bad stop before sending", async () => {
    const { broker, calls } = makeBroker(() => json(ORDER));
    await expect(broker.placeOrder(gated({ ...buy() as OrderRequest, qty: 1.5 } as OrderRequest))).rejects.toBeInstanceOf(RefusedError);
    await expect(broker.placeOrder(gated({ ...buy() as OrderRequest, clientOrderId: "ANCH-T7-S" } as OrderRequest))).rejects.toThrow(ConfigError);
    await expect(broker.placeOrder(gated({ ...stop() as OrderRequest, stopPrice: 0 } as OrderRequest))).rejects.toBeInstanceOf(RefusedError);
    expect(calls).toHaveLength(0);
  });
  it("duplicate client order ID gets a typed, permanent error", async () => {
    const { broker } = makeBroker(() => json({ code: 40010001, message: "client_order_id must be unique" }, 422));
    await expect(broker.placeOrder(buy())).rejects.toMatchObject({ code: "ALPACA_DUPLICATE_CLIENT_ORDER_ID", retryClass: "permanent" });
  });
  it("403 insufficient buying power is permanent and not retried", async () => {
    const { broker, calls } = makeBroker(() => json({ code: 40310000, message: "insufficient buying power" }, 403));
    const { clock } = makeBroker(() => json({}));
    await expect(submitWithLookup(broker, buy(), { clock })).rejects.toBeInstanceOf(RefusedError);
    expect(calls).toHaveLength(1);
  });

  it("T-CON-10: accepted then the reply hangs: lookup finds it, exactly one POST", async () => {
    const { broker, calls, clock } = makeBroker((c, init) => (c.method === "POST" ? hang(init) : json(ORDER)));
    const got = await submitWithLookup(broker, buy(), { clock });
    expect(got.clientOrderId).toBe("ANCH-T7-B");
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });
  it("T-CON-11: never recorded: lookup says not found, one re-send, then it works", async () => {
    let posts = 0;
    const { broker, calls, clock } = makeBroker((c, init) => {
      if (c.method === "POST") return ++posts === 1 ? hang(init) : json(ORDER);
      return json({ code: 40410000, message: "order not found" }, 404);
    });
    const sent: number[] = [];
    await submitWithLookup(broker, buy(), { clock, onSend: (_id, n) => { sent.push(n); }, random: () => 0 });
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(2);
    expect(sent).toEqual([1, 2]);
  });
  it("buy: three sends at most, then the temporary error is thrown", async () => {
    const { broker, calls, clock } = makeBroker((c) => (c.method === "POST" ? json({ code: 50010000, message: "x" }, 503) : json({ code: 40410000, message: "n" }, 404)));
    await expect(submitWithLookup(broker, buy(), { clock })).rejects.toBeInstanceOf(OrderOutcomeUnknownError);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(3);
  });
  it("429 on the submit is looked up too, then re-sent", async () => {
    let posts = 0;
    const { broker, clock } = makeBroker((c) => {
      if (c.method === "GET") return json({ code: 40410000, message: "n" }, 404);
      return ++posts === 1 ? json({ code: 42910000, message: "slow down" }, 429, { "retry-after": "1" }) : json(ORDER);
    });
    expect((await submitWithLookup(broker, buy(), { clock })).brokerOrderId).toBe(ORDER.id);
    expect(posts).toBe(2);
  });
  it("lost reply and the lookup also fails: outcome unknown, no second send", async () => {
    const { broker, calls, clock } = makeBroker((c, init) => (c.method === "POST" ? hang(init) : json({ code: 50010000, message: "x" }, 500)));
    await expect(submitWithLookup(broker, buy(), { clock })).rejects.toBeInstanceOf(OrderOutcomeUnknownError);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });
});

describe("retry classes and timeouts (T-CON-09, T-CON-13)", () => {
  it.each([[429, RateLimitedError], [500, UpstreamServerError], [503, UpstreamServerError]] as const)(
    "reads retry %s with waits 1, 2, 4 seconds then throw the temporary error", async (status, cls) => {
      const { broker, calls, clock } = makeBroker(() => json({ code: 1, message: "x" }, status));
      const start = clock.now().getTime();
      await expect(broker.getAccount()).rejects.toBeInstanceOf(cls);
      expect(calls).toHaveLength(4);
      const waited = clock.now().getTime() - start;
      expect(waited).toBeGreaterThanOrEqual(7_000);
      expect(waited).toBeLessThan(8_000);
    });
  it.each([401, 403, 404, 422])("%s is permanent: one try only", async (status) => {
    const { broker, calls } = makeBroker(() => json({ code: 1, message: "x" }, status));
    const err = await broker.getPositions().catch((e) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err.retryClass).toBe("permanent");
    expect(calls).toHaveLength(1);
  });
  it("a read that recovers on the third try returns the data", async () => {
    let n = 0;
    const { broker } = makeBroker(() => (++n < 3 ? json({ code: 1, message: "x" }, 502) : json(ACCOUNT)));
    expect((await broker.getAccount()).cash).toBe(100000);
  });
  it("every method ends by its timeout when the server hangs", async () => {
    const { broker } = makeBroker((_c, init) => hang(init), { timeoutMs: 10 });
    const calls: [string, () => Promise<unknown>][] = [
      ["getAccount", () => broker.getAccount()], ["getPositions", () => broker.getPositions()], ["getClock", () => broker.getClock()],
      ["getCalendar", () => broker.getCalendar("2026-12-14", "2026-12-18")], ["getAsset", () => broker.getAsset("AAPL")],
      ["getLatestPrices", () => broker.getLatestPrices(["AAPL"])], ["getOrderByClientId", () => broker.getOrderByClientId("ANCH-T7-B")],
      ["listOrders", () => broker.listOrders({ status: "open" })], ["cancelOrder", () => broker.cancelOrder("abc")],
    ];
    for (const [name, run] of calls) await expect(run(), name).rejects.toBeInstanceOf(TimeoutError);
  });
  it("a dropped connection is a temporary error", async () => {
    const { broker } = makeBroker(() => { throw new TypeError("fetch failed"); });
    await expect(broker.getClock()).rejects.toBeInstanceOf(UpstreamServerError);
  });
});

describe("cancel and the stop-before-sell helper (T-CON-08, Part 8.4)", () => {
  it("cancel of an open order sends DELETE", async () => {
    const { broker, calls } = makeBroker(() => new Response(null, { status: 204 }));
    await broker.cancelOrder("abc");
    expect(calls[0].method).toBe("DELETE");
  });
  it("cancel of an already final order counts as success; of a live order it fails", async () => {
    const final = makeBroker((c) => (c.method === "DELETE" ? json({ code: 42210000, message: "order is not cancelable" }, 422) : json({ ...ORDER, status: "filled", filled_qty: "10" })));
    await expect(final.broker.cancelOrder("abc")).resolves.toBeUndefined();
    const live = makeBroker((c) => (c.method === "DELETE" ? json({ code: 42210000, message: "x" }, 422) : json({ ...ORDER, status: "new" })));
    await expect(live.broker.cancelOrder("abc")).rejects.toBeInstanceOf(RefusedError);
  });
  it("helper: cancels, waits for pending_cancel to become final, then reports cancelled", async () => {
    const polls = ["new", "pending_cancel", "canceled"];
    let i = 0;
    const { broker, calls, clock } = makeBroker((c) => {
      if (c.method === "DELETE") return new Response(null, { status: 204 });
      return json({ ...ORDER, client_order_id: "ANCH-T7-STP", side: "sell", type: "stop", status: polls[Math.min(i++, 2)] });
    });
    const r = await cancelStopBeforeSell(broker, clock, "ANCH-T7-STP");
    expect(r.outcome).toBe("cancelled");
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
  });
  it("helper: no stop, stop already filled, and cancel that never confirms", async () => {
    const none = makeBroker(() => json({ code: 40410000, message: "n" }, 404));
    expect((await cancelStopBeforeSell(none.broker, none.clock, "ANCH-T7-STP")).outcome).toBe("no_stop");
    const filled = makeBroker(() => json({ ...ORDER, status: "filled", filled_qty: "10" }));
    expect((await cancelStopBeforeSell(filled.broker, filled.clock, "ANCH-T7-STP")).outcome).toBe("filled");
    const stuck = makeBroker((c) => (c.method === "DELETE" ? new Response(null, { status: 204 }) : json({ ...ORDER, status: "pending_cancel" })));
    await expect(cancelStopBeforeSell(stuck.broker, stuck.clock, "ANCH-T7-STP", { maxPolls: 2 })).rejects.toMatchObject({ code: "ALPACA_STOP_CANCEL_PENDING" });
  });
});

describe("secrets never appear in errors (T-K9-11, T-K9-12)", () => {
  const leaks = (e: unknown) => {
    const text = [String((e as Error).message), (e as Error).stack, inspect(e, { depth: 6 }), JSON.stringify(e)].join("\n");
    return text.includes(FAKE_KEY_ID) || text.includes(FAKE_SECRET) || /apca|authorization/i.test(text);
  };
  it.each([401, 403, 429, 500, "hang", "network"] as const)("error for %s holds no key or header", async (mode) => {
    const { broker } = makeBroker((_c, init) => {
      if (mode === "hang") return hang(init);
      if (mode === "network") throw new TypeError(`fetch failed ${FAKE_KEY_ID}`);
      return json({ code: 1, message: `bad key ${FAKE_KEY_ID} ${FAKE_SECRET}` }, mode);
    }, { timeoutMs: 10 });
    const err = await broker.getAccount().catch((e) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(leaks(err)).toBe(false);
    const order = await broker.placeOrder(buy()).catch((e) => e);
    expect(order).toBeInstanceOf(AppError);
    expect(leaks(order)).toBe(false);
  });
  it("a bad-shape reply does not echo the reply values", async () => {
    const { broker } = makeBroker(() => json({ ...ACCOUNT, cash: `secret-${FAKE_SECRET}` }));
    const err = await broker.getAccount().catch((e) => e);
    expect(err).toBeInstanceOf(ResponseShapeError);
    expect(leaks(err)).toBe(false);
  });
  it("a redirect is not followed and is refused", async () => {
    const { broker, calls } = makeBroker(() => new Response(null, { status: 302, headers: { location: "https://evil.example/" } }));
    await expect(broker.getAccount()).rejects.toBeInstanceOf(RefusedError);
    expect(calls).toHaveLength(1);
    expect(calls[0].url.host).toBe("paper-api.alpaca.markets");
  });
  it("NotFoundError class is used for a 404 on a plain read", async () => {
    const { broker } = makeBroker(() => json({ code: 1, message: "x" }, 404));
    await expect(broker.getClock()).rejects.toBeInstanceOf(NotFoundError);
  });
});
