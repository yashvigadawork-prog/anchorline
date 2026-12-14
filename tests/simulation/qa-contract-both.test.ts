// QA (independent). The BrokerAdapter contract (T-CON-01 to T-CON-13, T-SIM-04/06/07/08, K5, K12) run against BOTH
// SimBroker and AlpacaBroker. AlpacaBroker talks to a stateful pretend Alpaca server (tests/simulation/_fake-alpaca.ts),
// not to a hand-scripted single reply, so a duplicate order would really show up as a second order on the server.
import { describe, expect, it } from "vitest";
import { AlpacaBroker } from "@/lib/broker/alpaca";
import { clientOrderId } from "@/lib/broker/order-ids";
import { SimBroker } from "@/lib/broker/sim";
import { submitWithLookup } from "@/lib/broker/submit";
import {
  AppError, NotFoundError, OrderOutcomeUnknownError, RateLimitedError, RefusedError, UpstreamServerError,
  type BrokerAdapter, type GatedOrder, type OrderRequest,
} from "@/lib/broker/types";
import { createFakeClock } from "@/lib/market/clock";
import { ENV } from "../unit/_alpaca-mock";
import { FakeAlpaca } from "./_fake-alpaca";

const T0 = new Date("2026-12-14T15:00:00Z"); // Monday, market open
const gated = (o: OrderRequest) => o as GatedOrder; // test-only: the real gate (Step 3) is the only builder
const buy = (code: string, qty: number, symbol = "AAPL") => gated({ kind: "entry_buy", symbol, qty, type: "market", timeInForce: "day", clientOrderId: clientOrderId(code, "B") });
const sell = (code: string, qty: number, symbol = "AAPL") => gated({ kind: "exit_sell", symbol, qty, type: "market", timeInForce: "day", clientOrderId: clientOrderId(code, "S") });
const stop = (code: string, qty: number, price: number, symbol = "AAPL") => gated({ kind: "protective_stop", symbol, qty, type: "stop", stopPrice: price, timeInForce: "gtc", clientOrderId: clientOrderId(code, "STP") });

interface Rig {
  name: string;
  broker: BrokerAdapter;
  clock: ReturnType<typeof createFakeClock>;
  setPrice(symbol: string, price: number): void;
  /** The next call of this method fails with an HTTP status. */
  failNext(method: "getAccount" | "getPositions" | "getClock" | "getOrderByClientId", status: number, times?: number): void;
  lostReplyNext(): void; // order accepted, answer lost
  lostRequestNext(): void; // order never arrives, answer lost
  postCount(): number | null;
  startingCash(): number;
}

function simRig(opts: { startingCash?: number } = {}): Rig {
  const clock = createFakeClock(T0);
  const sim = new SimBroker({ clock, prices: { AAPL: 50, MSFT: 100 }, startingCash: opts.startingCash });
  const path = { getAccount: "getAccount", getPositions: "getPositions", getClock: "getClock", getOrderByClientId: "getOrderByClientId" } as const;
  return {
    name: "SimBroker", broker: sim, clock,
    setPrice: (s, p) => sim.setPrice(s, p),
    failNext: (m, status, times = 1) => sim.failNext(path[m], status, times),
    lostReplyNext: () => sim.failNext("placeOrder", "timeout_after_accept"),
    lostRequestNext: () => sim.failNext("placeOrder", "timeout_before_accept"),
    postCount: () => null,
    startingCash: () => opts.startingCash ?? 100_000,
  };
}
function alpacaRig(): Rig {
  const clock = createFakeClock(T0);
  const fake = new FakeAlpaca(clock);
  const broker = new AlpacaBroker({ clock, fetch: fake.fetch, env: ENV, timeoutMs: 30 });
  const route = { getAccount: /GET \/v2\/account/, getPositions: /GET \/v2\/positions/, getClock: /GET \/v2\/clock/, getOrderByClientId: /by_client_order_id/ };
  return {
    name: "AlpacaBroker (pretend server)", broker, clock,
    setPrice: (s, p) => fake.setPrice(s, p),
    failNext: (m, status, times = 1) => fake.failNext(route[m], status, times),
    lostReplyNext: () => fake.lostReplyNext(),
    lostRequestNext: () => fake.lostRequestNext(),
    postCount: () => fake.postCount,
    startingCash: () => 100_000,
  };
}

async function heldOrders(r: Rig): Promise<number> {
  return (await r.broker.listOrders({ status: "all" })).length;
}

for (const make of [simRig, alpacaRig]) {
  const probe = make();
  describe(`BrokerAdapter contract: ${probe.name}`, () => {
    it("[T-CON-01] clock: UTC instants, open now, closed on a Saturday", async () => {
      const r = make();
      const c = await r.broker.getClock();
      expect(c.isOpen).toBe(true);
      expect(c.timestamp.getTime()).toBe(T0.getTime());
      expect(c.nextClose.toISOString()).toBe("2026-12-14T21:00:00.000Z");
      expect(c.nextOpen.toISOString()).toBe("2026-12-15T14:30:00.000Z");
      r.clock.set(new Date("2026-12-12T12:30:00Z"));
      const sat = await r.broker.getClock();
      expect(sat.isOpen).toBe(false);
      expect(sat.nextOpen.toISOString()).toBe("2026-12-14T14:30:00.000Z");
    });
    it("[T-CON-02] calendar: trading days only, ordered, UTC, early close honoured", async () => {
      const cal = await make().broker.getCalendar("2026-12-14", "2026-12-26");
      expect(cal.map((d) => d.date)).toEqual(["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24"]);
      expect(cal[0].openUtc.toISOString()).toBe("2026-12-14T14:30:00.000Z");
      expect(cal[0].closeUtc.toISOString()).toBe("2026-12-14T21:00:00.000Z");
      expect(cal.at(-1)!.closeUtc.toISOString()).toBe("2026-12-24T18:00:00.000Z");
      expect((await make().broker.getCalendar("2026-12-12", "2026-12-13"))).toEqual([]);
    });
    it("[T-CON-03] account: numbers, cash separate from equity, and no buying-power field at all", async () => {
      const a = await make().broker.getAccount();
      expect(a).toMatchObject({ cash: 100_000, equity: 100_000, status: "ACTIVE", tradingBlocked: false, accountBlocked: false });
      expect(JSON.stringify(a)).not.toMatch(/buying/i);
      expect(a.fetchedAt.getTime()).toBe(T0.getTime());
    });
    it("[T-CON-05] positions: empty list, not null", async () => expect(await make().broker.getPositions()).toEqual([]));

    it("[T-SIM-02 / T-CON] buy 10 at 50, then sell at 55: exact cash and equity", async () => {
      const r = make();
      await r.broker.placeOrder(buy("T1", 10));
      expect((await r.broker.getOrderByClientId(clientOrderId("T1", "B")))).toMatchObject({ status: "filled", filledQty: 10, filledAvgPrice: 50 });
      expect(await r.broker.getAccount()).toMatchObject({ cash: 99_500, equity: 100_000 });
      expect(await r.broker.getPositions()).toMatchObject([{ symbol: "AAPL", qty: 10, avgEntryPrice: 50, side: "long" }]);
      r.setPrice("AAPL", 55);
      await r.broker.placeOrder(sell("T1", 10));
      await r.broker.getAccount();
      expect(await r.broker.getAccount()).toMatchObject({ cash: 100_050, equity: 100_050 });
      expect(await r.broker.getPositions()).toEqual([]);
    });

    it("[T-SIM-04 / K5] the broker accepts a buy above cash (margin), so cash goes negative: a risk engine that reads buying power would be caught", async () => {
      const r = make();
      r.setPrice("AAPL", 100);
      await r.broker.placeOrder(buy("T1", 800)); // 80,000 of 100,000 cash
      await r.broker.getAccount();
      await r.broker.placeOrder(buy("T2", 200, "MSFT")); // 20,000 at 100 each: uses the rest of the cash
      await r.broker.getAccount();
      // now cash is 0; more than cash but inside buying power (2x equity - positions) is still accepted:
      await r.broker.placeOrder(buy("T3", 100, "MSFT")).catch(() => undefined);
      const acct = await r.broker.getAccount();
      expect(acct.cash).toBeLessThan(0);
    });
    it("[T-SIM-04 / K5] ... but only as far as buying power: a huge buy is refused with a permanent error", async () => {
      const r = make();
      await expect(r.broker.placeOrder(buy("T1", 1_000_000))).rejects.toMatchObject({ retryClass: "permanent" });
      expect((await r.broker.getAccount()).cash).toBe(100_000);
    });

    it("[T-CON-06] lookup by client order ID: found, or null for an unknown ID", async () => {
      const r = make();
      await r.broker.placeOrder(buy("T1", 5));
      expect((await r.broker.getOrderByClientId(clientOrderId("T1", "B")))?.clientOrderId).toBe("ANCH-T1-B");
      expect(await r.broker.getOrderByClientId(clientOrderId("T9", "B"))).toBeNull();
    });
    it("[T-CON-07, T-SIM-06] duplicate client order ID: permanent typed error, exactly one order exists", async () => {
      const r = make();
      await r.broker.placeOrder(buy("T1", 5));
      await expect(r.broker.placeOrder(buy("T1", 5))).rejects.toMatchObject({ code: "ALPACA_DUPLICATE_CLIENT_ORDER_ID", retryClass: "permanent" });
      expect(await heldOrders(r)).toBe(1);
      expect((await r.broker.getPositions())[0].qty).toBe(5);
    });
    it("[T-SIM-16] no shorting, no oversell, whole shares only, no zero or negative size", async () => {
      const r = make();
      await expect(r.broker.placeOrder(sell("T1", 1))).rejects.toBeInstanceOf(RefusedError);
      await r.broker.placeOrder(buy("T2", 5, "MSFT"));
      await r.broker.getAccount();
      await expect(r.broker.placeOrder(sell("T2", 6, "MSFT"))).rejects.toBeInstanceOf(RefusedError);
      for (const q of [1.5, 0, -3, NaN]) await expect(r.broker.placeOrder(buy(`Q${Math.abs(q) || 0}`.replace(/\W/g, "_"), q))).rejects.toBeInstanceOf(RefusedError);
      expect(await heldOrders(r)).toBe(1); // only the one real buy
    });
    it("[T-SIM-15, T-CON-08] an open stop reserves the shares; cancel the stop and the sell is accepted; cancelling a final order is a no-op", async () => {
      const r = make();
      await r.broker.placeOrder(buy("T1", 10));
      await r.broker.getAccount();
      await r.broker.placeOrder(stop("T1", 10, 48));
      await expect(r.broker.placeOrder(sell("T1", 10))).rejects.toBeInstanceOf(RefusedError);
      const stp = (await r.broker.getOrderByClientId(clientOrderId("T1", "STP")))!;
      expect(stp).toMatchObject({ type: "stop", timeInForce: "gtc", stopPrice: 48 });
      await r.broker.cancelOrder(stp.brokerOrderId);
      expect((await r.broker.getOrderByClientId(clientOrderId("T1", "STP")))?.status).toBe("canceled");
      await r.broker.placeOrder(sell("T1", 10));
      const filled = (await r.broker.getOrderByClientId(clientOrderId("T1", "S")))!;
      expect(filled.status).toBe("filled");
      await expect(r.broker.cancelOrder(filled.brokerOrderId)).resolves.toBeUndefined();
      expect((await r.broker.getOrderByClientId(clientOrderId("T1", "S")))?.status).toBe("filled");
      await expect(r.broker.cancelOrder("no-such-id")).rejects.toBeInstanceOf(NotFoundError);
    });
    it("[T-SIM-13, T-SIM-14] stop triggers at or below its price and fills at the market, not the stop price (gap down)", async () => {
      const r = make();
      r.setPrice("AAPL", 100);
      await r.broker.placeOrder(buy("T1", 10));
      await r.broker.getAccount();
      await r.broker.placeOrder(stop("T1", 10, 96));
      for (const p of [100, 96.01]) { r.setPrice("AAPL", p); expect((await r.broker.getOrderByClientId(clientOrderId("T1", "STP")))?.status).toBe("new"); }
      r.setPrice("AAPL", 90);
      expect(await r.broker.getOrderByClientId(clientOrderId("T1", "STP"))).toMatchObject({ status: "filled", filledAvgPrice: 90 });
    });
    it("[asset, prices] unknown symbol is null and has no quote; known symbol is tradable", async () => {
      const b = make().broker;
      expect(await b.getAsset("ZZZZ")).toBeNull();
      expect((await b.getAsset("AAPL"))?.tradable).toBe(true);
      expect(Object.keys(await b.getLatestPrices(["AAPL", "ZZZZ"]))).toEqual(["AAPL"]);
    });

    // ----- errors: same class on both -----
    for (const [status, retry] of [[429, "temporary"], [500, "temporary"], [503, "temporary"], [401, "permanent"], [403, "permanent"], [404, "permanent"], [422, "permanent"]] as const) {
      it(`[T-CON-09 / T-SIM-09] HTTP ${status} on a read is a ${retry} typed error`, async () => {
        const r = make();
        r.failNext("getPositions", status, 10);
        const err = await r.broker.getPositions().catch((e) => e);
        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).retryClass).toBe(retry);
        if (status === 429) expect(err).toBeInstanceOf(RateLimitedError);
        if (status >= 500) expect(err).toBeInstanceOf(UpstreamServerError);
      });
    }
    it("[T-CON-09] a read that fails twice with 503 and then recovers: Alpaca retries (Sim passes the raw fault through)", async () => {
      const r = make();
      r.failNext("getAccount", 503, 2);
      if (r.name.startsWith("Alpaca")) expect((await r.broker.getAccount()).cash).toBe(100_000);
      else await expect(r.broker.getAccount()).rejects.toBeInstanceOf(UpstreamServerError);
    });

    // ----- K12: timeouts and duplicates -----
    it("[T-CON-10, T-SIM-07, K12] order accepted but the reply is lost: lookup finds it, NO second send, exactly one order", async () => {
      const r = make();
      r.lostReplyNext();
      const sent: number[] = [];
      const got = await submitWithLookup(r.broker, buy("T7", 10), { clock: r.clock, onSend: (_i, n) => { sent.push(n); } });
      expect(got.clientOrderId).toBe("ANCH-T7-B");
      expect(sent).toEqual([1]);
      expect(await heldOrders(r)).toBe(1);
      await r.broker.getAccount();
      expect(await r.broker.getPositions()).toMatchObject([{ qty: 10 }]);
      if (r.postCount() !== null) expect(r.postCount()).toBe(1);
    });
    it("[T-CON-10, K12] the raw call after a lost reply says 'outcome unknown', and a blind second send is refused as a duplicate", async () => {
      const r = make();
      r.lostReplyNext();
      await expect(r.broker.placeOrder(buy("T7", 10))).rejects.toBeInstanceOf(OrderOutcomeUnknownError);
      await expect(r.broker.placeOrder(buy("T7", 10))).rejects.toMatchObject({ code: "ALPACA_DUPLICATE_CLIENT_ORDER_ID" });
      expect(await heldOrders(r)).toBe(1);
    });
    it("[T-CON-11, T-SIM-08, K12] request lost before it arrived: lookup says not found, one re-send, exactly one order", async () => {
      const r = make();
      r.lostRequestNext();
      const sent: number[] = [];
      await submitWithLookup(r.broker, buy("T7", 10), { clock: r.clock, onSend: (_i, n) => { sent.push(n); }, random: () => 0 });
      expect(sent).toEqual([1, 2]);
      expect(await heldOrders(r)).toBe(1);
    });
    it("[K12] lost reply AND the lookup fails: outcome unknown is raised and nothing more is sent", async () => {
      const r = make();
      r.lostReplyNext();
      r.failNext("getOrderByClientId", 500, 20);
      await expect(submitWithLookup(r.broker, buy("T7", 10), { clock: r.clock })).rejects.toBeInstanceOf(OrderOutcomeUnknownError);
      expect(await heldOrders(r)).toBe(1);
      if (r.postCount() !== null) expect(r.postCount()).toBe(1);
    });
    it("[K12] the same order submitted by two parallel jobs (a duplicate trigger) ends as one order", async () => {
      const r = make();
      const results = await Promise.allSettled([submitWithLookup(r.broker, buy("T8", 10), { clock: r.clock }), submitWithLookup(r.broker, buy("T8", 10), { clock: r.clock })]);
      // One may succeed and the other fail as a duplicate, but the broker can only hold one order.
      expect(results.some((x) => x.status === "fulfilled")).toBe(true);
      expect(await heldOrders(r)).toBe(1);
      await r.broker.getAccount();
      expect((await r.broker.getPositions())[0].qty).toBe(10);
    });
  });
}

describe("AlpacaBroker only: money fields from the server", () => {
  it("[T-CON-04] cash or equity that is missing, null, 'abc', 'NaN', '' or '1e5' is a ResponseShapeError (never NaN passed on)", async () => {
    for (const bad of [undefined, null, "abc", "NaN", "", "1e5", "Infinity", " ", "--5", "5.", ".5"]) {
      for (const field of ["cash", "equity"]) {
        const clock = createFakeClock(T0);
        const fake = new FakeAlpaca(clock);
        const base = fake.fetch;
        const broker = new AlpacaBroker({
          clock, env: ENV, timeoutMs: 30,
          fetch: (async (u: URL, i: RequestInit) => {
            const res = await base(u, i);
            if (new URL(String(u)).pathname !== "/v2/account") return res;
            const body = await res.json();
            if (bad === undefined) delete body[field]; else body[field] = bad;
            return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
          }) as typeof fetch,
        });
        await expect(broker.getAccount(), `${field}=${JSON.stringify(bad)}`).rejects.toMatchObject({ name: "ResponseShapeError" });
      }
    }
  });
  it("[K5] the account object is built from cash, never from buying_power, even when buying_power is huge", async () => {
    const clock = createFakeClock(T0);
    const fake = new FakeAlpaca(clock);
    const broker = new AlpacaBroker({ clock, fetch: fake.fetch, env: ENV });
    const a = await broker.getAccount();
    const wire = await (await fake.fetch(new URL("https://paper-api.alpaca.markets/v2/account"))).json();
    expect(Number(wire.buying_power)).toBeGreaterThan(a.cash); // the wire value is bigger (margin)
    expect(JSON.stringify(a)).not.toContain(String(wire.buying_power));
    expect(a.cash).toBe(100_000);
  });
  it("[T-K9-12, K1] no request ever goes to a host other than the paper and data hosts, and every request carries the key only to them", async () => {
    const clock = createFakeClock(T0);
    const fake = new FakeAlpaca(clock);
    const broker = new AlpacaBroker({ clock, fetch: fake.fetch, env: ENV });
    await broker.getAccount(); await broker.getClock(); await broker.getPositions(); await broker.getLatestPrices(["AAPL"]);
    await broker.placeOrder(buy("T1", 1)); await broker.getOrderByClientId("ANCH-T1-B"); await broker.listOrders({ status: "all" });
    expect(new Set(fake.requests.map((r) => r.url.host))).toEqual(new Set(["paper-api.alpaca.markets", "data.alpaca.markets"]));
    expect(fake.requests.every((r) => r.url.protocol === "https:")).toBe(true);
    expect(fake.requests.every((r) => r.redirect === "manual")).toBe(true); // a redirect is never followed, so the key cannot travel to another host
    expect(fake.requests.every((r) => r.headers.get("APCA-API-KEY-ID") === ENV.ALPACA_KEY_ID)).toBe(true);
  });
});
