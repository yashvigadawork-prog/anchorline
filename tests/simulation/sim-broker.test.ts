// Written by backend, to be reviewed. SimBroker behaviour: T-SIM-01 to T-SIM-23 of tests/cases/step1-2.md.
import { describe, expect, it, vi } from "vitest";
import { submitWithLookup } from "@/lib/broker/submit";
import { OrderOutcomeUnknownError, RateLimitedError, RefusedError, TimeoutError, UpstreamServerError } from "@/lib/broker/types";
import { buy, id, makeSim, sell, stopOrder } from "./_sim-utils";

describe("accounting", () => {
  it("T-SIM-01: a full flow needs no network and no environment", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (() => { throw new Error("network used"); }) as typeof fetch;
    const saved = { ...process.env };
    for (const k of Object.keys(process.env)) delete process.env[k];
    try {
      const { sim } = makeSim();
      expect((await sim.getClock()).isOpen).toBe(true);
      await sim.placeOrder(buy("T1", 10));
      expect((await sim.getOrderByClientId(id("T1", "B")))?.status).toBe("filled");
      await sim.placeOrder(sell("T1", 10));
      expect((await sim.getPositions())).toEqual([]);
    } finally {
      globalThis.fetch = realFetch;
      Object.assign(process.env, saved);
    }
  });
  it("T-SIM-02 and 03: buy 10 at 50, sell at 55", async () => {
    const { sim } = makeSim();
    const placed = await sim.placeOrder(buy("T1", 10));
    expect(placed.status).toBe("new"); // fills on the next call, like Alpaca
    const o = await sim.getOrderByClientId(id("T1", "B"));
    expect(o).toMatchObject({ status: "filled", filledQty: 10, filledAvgPrice: 50 });
    expect(await sim.getAccount()).toMatchObject({ cash: 99500, equity: 100000, status: "ACTIVE" });
    expect(await sim.getPositions()).toMatchObject([{ symbol: "AAPL", qty: 10, avgEntryPrice: 50 }]);
    sim.setPrice("AAPL", 55);
    await sim.placeOrder(sell("T1", 10));
    expect(await sim.getAccount()).toMatchObject({ cash: 100050, equity: 100050 });
    expect(await sim.getPositions()).toEqual([]);
    expect(sim.realizedPnl()).toBe(50);
  });
  it("T-SIM-04: a buy above cash but inside buying power is accepted and cash goes negative", async () => {
    const { sim } = makeSim({ startingCash: 10_000, prices: { AAPL: 100, MSFT: 100 } });
    expect(sim.buyingPower()).toBeGreaterThan(10_000);
    await sim.placeOrder(buy("T1", 150));
    const acct = await sim.getAccount();
    expect(acct.cash).toBe(-5000);
    expect(acct.equity).toBe(10_000);
    await expect(sim.placeOrder(buy("T2", 100, "MSFT"))).rejects.toMatchObject({ code: "SIM_INSUFFICIENT_FUNDS" }); // beyond buying power
  });
  it("T-SIM-05: cashOnly refuses the same order and changes nothing", async () => {
    const { sim } = makeSim({ startingCash: 10_000, prices: { AAPL: 100 }, cashOnly: true });
    await expect(sim.placeOrder(buy("T1", 150))).rejects.toBeInstanceOf(RefusedError);
    expect((await sim.getAccount()).cash).toBe(10_000);
    expect(await sim.getPositions()).toEqual([]);
  });
  it("T-SIM-22: 1000 round trips at 33.33 x 3 keep exact cents", async () => {
    const { sim } = makeSim({ prices: { AAPL: 33.33 } });
    for (let i = 0; i < 1000; i++) {
      await sim.placeOrder(buy(`R${i}`, 3));
      await sim.getAccount();
      await sim.placeOrder(sell(`R${i}`, 3));
      await sim.getAccount();
    }
    expect(await sim.getAccount()).toMatchObject({ cash: 100000, equity: 100000 });
  });
});

describe("order rules", () => {
  it("T-SIM-06: duplicate client order ID is refused, one order exists", async () => {
    const { sim } = makeSim();
    await sim.placeOrder(buy("T1", 5));
    await expect(sim.placeOrder(buy("T1", 5))).rejects.toMatchObject({ code: "ALPACA_DUPLICATE_CLIENT_ORDER_ID", retryClass: "permanent" });
    expect(await sim.listOrders({ status: "all" })).toHaveLength(1);
    expect((await sim.getPositions())[0].qty).toBe(5);
  });
  it("T-SIM-16: no shorting, no selling more than held, whole shares only", async () => {
    const { sim } = makeSim();
    await expect(sim.placeOrder(sell("T1", 1))).rejects.toBeInstanceOf(RefusedError);
    await sim.placeOrder(buy("T2", 5, "MSFT"));
    await expect(sim.placeOrder(sell("T2", 6, "MSFT"))).rejects.toBeInstanceOf(RefusedError);
    await expect(sim.placeOrder(buy("T3", 1.5))).rejects.toBeInstanceOf(RefusedError);
  });
  it("T-SIM-23: a halted or unknown symbol is refused", async () => {
    const { sim } = makeSim();
    sim.setHalted("AAPL");
    await expect(sim.placeOrder(buy("T1", 1))).rejects.toBeInstanceOf(RefusedError);
    await expect(sim.placeOrder(buy("T2", 1, "ZZZZ"))).rejects.toBeInstanceOf(RefusedError);
    expect(await sim.getAsset("ZZZZ")).toBeNull();
  });
  it("wash-trade rule: a stop cannot be placed while the buy is still open (so the stop follows the full fill)", async () => {
    const { sim } = makeSim();
    sim.planPartialFill(4);
    await sim.placeOrder(buy("T1", 10));
    await sim.getAccount(); // 4 of 10 filled, buy still open
    await expect(sim.placeOrder(stopOrder("T1", 4, 48))).rejects.toMatchObject({ code: "SIM_WASH_TRADE" });
    sim.fillRemaining(id("T1", "B"));
    await expect(sim.placeOrder(stopOrder("T1", 10, 48))).resolves.toMatchObject({ type: "stop", timeInForce: "gtc" });
  });
});

describe("stops and reserved shares", () => {
  async function held() {
    const ctx = makeSim();
    await ctx.sim.placeOrder(buy("T1", 10));
    await ctx.sim.getAccount();
    await ctx.sim.placeOrder(stopOrder("T1", 10, 48));
    return ctx;
  }
  it("T-SIM-15: an open stop reserves the shares; after cancelling, the sell is accepted", async () => {
    const { sim } = await held();
    await expect(sim.placeOrder(sell("T1", 10))).rejects.toMatchObject({ code: "SIM_INSUFFICIENT_QTY" });
    const stop = (await sim.getOrderByClientId(id("T1", "STP")))!;
    await sim.cancelOrder(stop.brokerOrderId);
    await sim.placeOrder(sell("T1", 10));
    expect((await sim.getOrderByClientId(id("T1", "S")))?.status).toBe("filled");
  });
  it("T-SIM-13: the stop triggers at or below its price, not above", async () => {
    const ctx = makeSim({ prices: { AAPL: 100 } });
    await ctx.sim.placeOrder(buy("T1", 10));
    await ctx.sim.getAccount();
    await ctx.sim.placeOrder(stopOrder("T1", 10, 96));
    for (const p of [100, 96.01]) { ctx.sim.setPrice("AAPL", p); expect((await ctx.sim.getOrderByClientId(id("T1", "STP")))?.status).toBe("new"); }
    ctx.sim.setPrice("AAPL", 96);
    expect(await ctx.sim.getOrderByClientId(id("T1", "STP"))).toMatchObject({ status: "filled", filledAvgPrice: 96 });
    expect(await ctx.sim.getPositions()).toEqual([]);
  });
  it("T-SIM-14: a gap down fills at the gap price, not the stop price", async () => {
    const ctx = makeSim({ prices: { AAPL: 100 } });
    await ctx.sim.placeOrder(buy("T1", 10));
    await ctx.sim.getAccount();
    await ctx.sim.placeOrder(stopOrder("T1", 10, 96));
    ctx.clock.set(new Date("2026-12-14T21:30:00Z")); // closed
    ctx.sim.setPrice("AAPL", 90);
    expect((await ctx.sim.getOrderByClientId(id("T1", "STP")))?.status).toBe("new"); // never fills while closed
    ctx.clock.set(new Date("2026-12-15T14:30:00Z"));
    expect(await ctx.sim.getOrderByClientId(id("T1", "STP"))).toMatchObject({ status: "filled", filledAvgPrice: 90 });
  });
});

describe("clock realism", () => {
  it("T-SIM-11: an order sent while closed waits and fills at the next open", async () => {
    const { sim, clock } = makeSim({}, new Date("2026-12-14T22:00:00Z"));
    const o = await sim.placeOrder(buy("T1", 10));
    expect(o.status).toBe("accepted");
    expect((await sim.getOrderByClientId(id("T1", "B")))?.filledQty).toBe(0);
    clock.set(new Date("2026-12-15T14:29:00Z"));
    expect((await sim.getOrderByClientId(id("T1", "B")))?.filledQty).toBe(0);
    clock.set(new Date("2026-12-15T14:30:00Z"));
    sim.setPrice("AAPL", 51);
    expect(await sim.getOrderByClientId(id("T1", "B"))).toMatchObject({ status: "filled", filledAvgPrice: 51 });
  });
  it("T-SIM-12: an unfilled day order expires at the close; GTC stays", async () => {
    const { sim, clock } = makeSim();
    await sim.placeOrder(buy("T1", 10));
    sim.setHalted("AAPL");
    clock.set(new Date("2026-12-14T21:00:00Z"));
    expect(await sim.getOrderByClientId(id("T1", "B"))).toMatchObject({ status: "expired", filledQty: 0 });
    expect(await sim.getPositions()).toEqual([]);
    expect((await sim.getAccount()).cash).toBe(100000);
  });
  it("clock and calendar have the same shape as Alpaca's", async () => {
    const { sim, clock } = makeSim();
    expect(await sim.getClock()).toEqual({
      timestamp: clock.now(), isOpen: true, nextOpen: new Date("2026-12-15T14:30:00Z"), nextClose: new Date("2026-12-14T21:00:00Z"),
    });
    clock.set(new Date("2026-12-12T12:00:00Z")); // Saturday
    const c = await sim.getClock();
    expect(c.isOpen).toBe(false);
    expect(c.nextOpen).toEqual(new Date("2026-12-14T14:30:00Z"));
    const cal = await sim.getCalendar("2026-12-14", "2026-12-18");
    expect(cal).toHaveLength(5);
    expect(cal[0].openUtc).toEqual(new Date("2026-12-14T14:30:00Z"));
  });
});

describe("partial fills", () => {
  it("T-SIM-10: 40 of 100 fill first; the trade is not complete until the rest fills", async () => {
    const { sim } = makeSim();
    sim.planPartialFill(40);
    await sim.placeOrder(buy("T1", 100));
    const first = await sim.getOrderByClientId(id("T1", "B"));
    expect(first).toMatchObject({ status: "partially_filled", filledQty: 40 });
    expect(await sim.getPositions()).toMatchObject([{ qty: 40 }]);
    expect((await sim.getAccount()).cash).toBe(100000 - 40 * 50);
    expect((await sim.getOrderByClientId(id("T1", "B")))?.status).toBe("partially_filled"); // still open
    expect((await sim.listOrders({ status: "open" })).map((o) => o.clientOrderId)).toEqual([id("T1", "B")]);
    sim.fillRemaining(id("T1", "B"));
    expect(await sim.getOrderByClientId(id("T1", "B"))).toMatchObject({ status: "filled", filledQty: 100 });
    expect(await sim.getPositions()).toMatchObject([{ qty: 100 }]);
  });
  it("T-SIM-18: the same seed gives the same result; different seeds differ somewhere", async () => {
    const run = async (seed: number) => {
      const { sim } = makeSim({ seed, partialFillProbability: 0.7 });
      const trail: number[] = [];
      for (let i = 0; i < 20; i++) {
        await sim.placeOrder(buy(`P${i}`, 50, i % 2 ? "AAPL" : "MSFT")).catch(() => undefined);
        trail.push((await sim.getOrderByClientId(id(`P${i}`, "B")))?.filledQty ?? -1);
        await sim.getAccount(); // settles the remainder
        const o = await sim.listOrders({ status: "all" });
        trail.push(o.reduce((s, x) => s + x.filledQty, 0));
        const pos = await sim.getPositions();
        for (const p of pos) { await sim.placeOrder({ ...sell(`P${i}`, p.qty, p.symbol), clientOrderId: id(`P${i}${p.symbol.length}`, "S") }).catch(() => undefined); }
      }
      return JSON.stringify(trail);
    };
    expect(await run(1)).toBe(await run(1));
    const outs = new Set([await run(1), await run(2), await run(3), await run(4)]);
    expect(outs.size).toBeGreaterThan(1);
  });
});

describe("scripted failures (T-SIM-07 to T-SIM-09, T-CON-09)", () => {
  it("T-SIM-07: timeout_after_accept: the caller sees a lost reply, lookup finds it, no second order", async () => {
    const { sim, clock } = makeSim();
    sim.failNext("placeOrder", "timeout_after_accept");
    const order = buy("T1", 10);
    const got = await submitWithLookup(sim, order, { clock });
    expect(got.clientOrderId).toBe(id("T1", "B"));
    expect(await sim.listOrders({ status: "all" })).toHaveLength(1);
    await sim.getAccount();
    expect(await sim.getPositions()).toMatchObject([{ qty: 10 }]);
  });
  it("T-SIM-07: raw placeOrder throws OrderOutcomeUnknownError yet the order exists", async () => {
    const { sim } = makeSim();
    sim.failNext("placeOrder", "timeout_after_accept");
    await expect(sim.placeOrder(buy("T1", 10))).rejects.toBeInstanceOf(OrderOutcomeUnknownError);
    expect(await sim.getOrderByClientId(id("T1", "B"))).not.toBeNull();
    await expect(sim.placeOrder(buy("T1", 10))).rejects.toMatchObject({ code: "ALPACA_DUPLICATE_CLIENT_ORDER_ID" });
  });
  it("T-SIM-08: timeout_before_accept: lookup says not found, exactly one re-send", async () => {
    const { sim, clock } = makeSim();
    sim.failNext("placeOrder", "timeout_before_accept");
    const sends: number[] = [];
    await submitWithLookup(sim, buy("T1", 10), { clock, onSend: (_i, n) => { sends.push(n); }, random: () => 0 });
    expect(sends).toEqual([1, 2]);
    expect(await sim.listOrders({ status: "all" })).toHaveLength(1);
  });
  it("T-SIM-09: fault classes", async () => {
    const { sim } = makeSim();
    sim.failNext("getAccount", 429);
    await expect(sim.getAccount()).rejects.toBeInstanceOf(RateLimitedError);
    sim.failNext("getAccount", 503);
    await expect(sim.getAccount()).rejects.toBeInstanceOf(UpstreamServerError);
    sim.failNext("getAccount", "timeout");
    await expect(sim.getAccount()).rejects.toBeInstanceOf(TimeoutError);
    for (const status of [401, 403, 404, 422]) {
      sim.failNext("getPositions", status);
      await expect(sim.getPositions()).rejects.toMatchObject({ retryClass: "permanent" });
    }
    sim.failNext("placeOrder", 403);
    await expect(sim.placeOrder(buy("T1", 1))).rejects.toMatchObject({ retryClass: "permanent" });
    sim.failNext("placeOrder", 429);
    await expect(sim.placeOrder(buy("T1", 1))).rejects.toMatchObject({ retryClass: "temporary" });
    sim.failNext("any", 503, 2);
    await expect(sim.getClock()).rejects.toBeInstanceOf(UpstreamServerError);
    await expect(sim.getCalendar("2026-12-14", "2026-12-14")).rejects.toBeInstanceOf(UpstreamServerError);
    await expect(sim.getClock()).resolves.toBeDefined();
  });
});

describe("determinism and isolation (T-SIM-17, 19, 20, 21)", () => {
  const script = async () => {
    const { sim } = makeSim({ seed: 9, partialFillProbability: 0.5 });
    await sim.placeOrder(buy("T1", 30));
    await sim.getAccount();
    sim.setPrice("AAPL", 52.25);
    await sim.placeOrder(stopOrder("T1", 10, 50)).catch(() => undefined);
    return JSON.stringify([await sim.getAccount(), await sim.getPositions(), await sim.listOrders({ status: "all" })]);
  };
  it("T-SIM-17: the same run twice is byte-equal", async () => expect(await script()).toBe(await script()));
  it("T-SIM-19: not affected by the machine date or time zone", async () => {
    const base = await script();
    vi.useFakeTimers({ now: new Date("2030-06-01T00:00:00Z") });
    const original = process.env.TZ;
    try {
      for (const tz of ["Asia/Kolkata", "UTC", "America/New_York"]) { process.env.TZ = tz; expect(await script()).toBe(base); }
    } finally { process.env.TZ = original; vi.useRealTimers(); }
  });
  it("T-SIM-20: two instances share nothing; reset restores the start", async () => {
    const a = makeSim().sim, b = makeSim().sim;
    await a.placeOrder(buy("T1", 10));
    await a.getAccount();
    expect(await b.listOrders({ status: "all" })).toEqual([]);
    a.reset();
    expect(await a.getAccount()).toMatchObject({ cash: 100000 });
    expect(await a.listOrders({ status: "all" })).toEqual([]);
  });
  it("T-SIM-21: a quote keeps its own timestamp and is not refreshed", async () => {
    const { sim, clock } = makeSim();
    const stamped = new Date("2026-12-14T14:50:00Z");
    sim.setPrice("AAPL", 51, stamped);
    clock.advance(10 * 60_000);
    expect((await sim.getLatestPrices(["AAPL", "ZZZZ"])).AAPL).toEqual({ symbol: "AAPL", price: 51, at: stamped });
    expect((await sim.getLatestPrices(["ZZZZ"])).ZZZZ).toBeUndefined();
  });
});
