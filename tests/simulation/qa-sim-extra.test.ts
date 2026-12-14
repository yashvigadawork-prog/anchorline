// QA (independent). SimBroker must let a cash bug through (K5), count money to the cent, and follow the real close.
import { describe, expect, it } from "vitest";
import { clientOrderId } from "@/lib/broker/order-ids";
import { SimBroker } from "@/lib/broker/sim";
import type { GatedOrder, OrderRequest } from "@/lib/broker/types";
import { createFakeClock } from "@/lib/market/clock";

const gated = (o: OrderRequest) => o as GatedOrder;
const buy = (code: string, qty: number, symbol = "AAPL") => gated({ kind: "entry_buy", symbol, qty, type: "market", timeInForce: "day", clientOrderId: clientOrderId(code, "B") });
const sell = (code: string, qty: number, symbol = "AAPL") => gated({ kind: "exit_sell", symbol, qty, type: "market", timeInForce: "day", clientOrderId: clientOrderId(code, "S") });
const mk = (at = "2026-12-14T15:00:00Z", extra: Partial<ConstructorParameters<typeof SimBroker>[0]> = {}) => {
  const clock = createFakeClock(new Date(at));
  return { clock, sim: new SimBroker({ clock, prices: { AAPL: 100, MSFT: 100 }, ...extra }) };
};

describe("[T-SIM-04, K5] the Sim lets a buying-power mistake through, so a K5 test can fail", () => {
  // Two stand-in sizers. The wrong one reads buying power (margin). The right one reads cash after a 10% reserve.
  const wrongSize = (bp: number, price: number) => Math.floor(bp / price);
  const rightSize = (cash: number, price: number) => Math.floor((cash * 0.9) / price);
  it("a sizer that uses buying power drives cash below zero; a sizer that uses cash leaves the 10% reserve", async () => {
    const wrong = mk("2026-12-14T15:00:00Z", { startingCash: 10_000 });
    const qty = wrongSize(wrong.sim.buyingPower(), 100);
    expect(qty).toBeGreaterThan(100); // more shares than the cash can pay for
    await wrong.sim.placeOrder(buy("W1", qty));
    expect((await wrong.sim.getAccount()).cash).toBeLessThan(0); // the K5 breach is visible

    const right = mk("2026-12-14T15:00:00Z", { startingCash: 10_000 });
    await right.sim.placeOrder(buy("R1", rightSize((await right.sim.getAccount()).cash, 100)));
    const a = await right.sim.getAccount();
    expect(a.cash).toBeGreaterThanOrEqual(1_000); // 10% of 10,000 kept
  });
  it("cashOnly mode refuses the wrong sizer outright (the strict switch for tests that need it)", async () => {
    const { sim } = mk("2026-12-14T15:00:00Z", { startingCash: 10_000, cashOnly: true });
    await expect(sim.placeOrder(buy("W1", wrongSize(sim.buyingPower(), 100)))).rejects.toMatchObject({ retryClass: "permanent" });
    expect((await sim.getAccount()).cash).toBe(10_000);
  });
  it("buying power is bigger than cash and is NOT in the Account the system sees", async () => {
    const { sim } = mk();
    expect(sim.buyingPower()).toBeGreaterThan((await sim.getAccount()).cash);
    expect(Object.keys(await sim.getAccount()).join()).not.toMatch(/buying/i);
  });
});

describe("[T-SIM-10, T-SIM-22] money is exact to the cent through partial fills", () => {
  const c = (x: number) => Math.round(x * 100); // compare in whole cents
  it("buy 3 at 33.33 in two pieces (1 then 2), sell 3 in two pieces: cash returns to exactly the start plus the price change", async () => {
    const { sim } = mk("2026-12-14T15:00:00Z", { prices: { AAPL: 33.33 } });
    sim.planPartialFill(1);
    await sim.placeOrder(buy("P1", 3));
    expect(c((await sim.getAccount()).cash)).toBe(c(100_000 - 33.33));
    expect((await sim.getPositions())[0]).toMatchObject({ qty: 1, avgEntryPrice: 33.33 });
    sim.fillRemaining(clientOrderId("P1", "B"));
    expect(c((await sim.getAccount()).cash)).toBe(c(100_000 - 99.99));
    sim.setPrice("AAPL", 34.17);
    sim.planPartialFill(2);
    await sim.placeOrder(sell("P1", 3));
    expect(c((await sim.getAccount()).cash)).toBe(c(100_000 - 99.99 + 68.34));
    sim.fillRemaining(clientOrderId("P1", "S"));
    const a = await sim.getAccount();
    expect(c(a.cash)).toBe(c(100_000 - 99.99 + 102.51));
    expect(a.equity).toBe(a.cash);
    expect(c(sim.realizedPnl())).toBe(252);
  });
  it("an order partly filled is not 'filled' and still reserves its unfilled shares against selling", async () => {
    const { sim } = mk();
    sim.planPartialFill(40);
    await sim.placeOrder(buy("P2", 100));
    expect((await sim.getOrderByClientId(clientOrderId("P2", "B")))?.status).toBe("partially_filled");
    await expect(sim.placeOrder(sell("P2", 40))).rejects.toMatchObject({ retryClass: "permanent" }); // wash-trade rule while the buy is open
  });
});

describe("[T-SIM-12, T-DLN-16] day orders expire at that day's real close", () => {
  it("on the early-close day (24 Dec 2026) a day order expires at 18:00Z, not 21:00Z", async () => {
    const { sim, clock } = mk("2026-12-24T17:30:00Z");
    sim.setHalted("AAPL"); // never fills
    // A halted symbol is refused at submit, so place first, then halt.
    sim.setHalted("AAPL", false);
    await sim.placeOrder(buy("E1", 10));
    sim.setHalted("AAPL");
    clock.set(new Date("2026-12-24T17:59:59.999Z"));
    expect((await sim.getOrderByClientId(clientOrderId("E1", "B")))?.status).toBe("new");
    clock.set(new Date("2026-12-24T18:00:00.000Z"));
    expect((await sim.getOrderByClientId(clientOrderId("E1", "B")))?.status).toBe("expired");
  });
  it("the Sim does not fill an order at 18:00Z or later on the early-close day", async () => {
    const { sim, clock } = mk("2026-12-24T18:30:00Z");
    const o = await sim.placeOrder(buy("E2", 10));
    expect(o.status).toBe("accepted"); // market closed
    clock.advance(60_000);
    expect((await sim.getOrderByClientId(clientOrderId("E2", "B")))?.filledQty).toBe(0);
    expect(await sim.getPositions()).toEqual([]);
  });
});

describe("[T-SIM-20] isolation", () => {
  it("ten instances run in parallel without sharing a cent", async () => {
    const sims = Array.from({ length: 10 }, (_, i) => mk("2026-12-14T15:00:00Z", { prices: { AAPL: 10 + i } }).sim);
    await Promise.all(sims.map((s, i) => s.placeOrder(buy(`I${i}`, i + 1))));
    const accts = await Promise.all(sims.map((s) => s.getAccount()));
    const c = (x: number) => Math.round(x * 100);
    accts.forEach((a, i) => expect(c(a.cash)).toBe(c(100_000 - (10 + i) * (i + 1))));
  });
});
