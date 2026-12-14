// Order gate with SimBroker end to end (no network): full trade life, lost replies, refusals.
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { clientOrderId } from "@/lib/broker/order-ids";
import { OrderOutcomeUnknownError, TimeoutError } from "@/lib/broker/types";
import * as s from "@/lib/db/schema";
import { loadActiveBrakes } from "@/lib/safety/breaker";
import { submitOrder } from "@/lib/safety/order-gate";
import { riskPass, seedTrade, setup, type Setup } from "../unit/_gate-utils";

const open: Setup[] = [];
afterAll(() => Promise.all(open.map((x) => x.client.close())));
const make = async () => { const x = await setup(); open.push(x); return x; };
const status = async (x: Setup, id: number) => (await x.db.select().from(s.trades).where(eq(s.trades.id, id)))[0].status;

describe("gate + SimBroker", () => {
  it("full life: buy, fill, stop after the fill, exit cancels the stop first, position gone, every move audited", async () => {
    const x = await make();
    const t = await seedTrade(x.db, "T1", "AAPL", "planned", { stop_price: 47 });
    let ctx = await x.mkCtx({ tradeIds: [t.id] });
    expect(await submitOrder({ purpose: "entry", tradeId: t.id, riskPass: riskPass(10, 50, x.clock.now()) }, ctx)).toMatchObject({ sent: true });
    expect(await status(x, t.id)).toBe("submitted");
    await x.sim.getAccount(); // fills
    // the job runner (Step 7) moves submitted -> open after reconcile; here do it through the state function
    const { transition } = await import("@/lib/state/transition");
    await transition(x.db as never, "trade", t.id, "open", { from: "submitted", reason: "filled", at: x.clock.now(), patch: { entry_qty: 10, entry_price: 50 } });
    ctx = await x.mkCtx({ tradeIds: [t.id] });
    expect(await submitOrder({ purpose: "stop", tradeId: t.id }, ctx)).toMatchObject({ sent: true });
    expect(await submitOrder({ purpose: "exit", tradeId: t.id, reason: "time_limit", reasonText: "day 3 close" }, ctx)).toMatchObject({ sent: true });
    await x.sim.getAccount();
    expect(await x.sim.getPositions()).toEqual([]);
    expect(await status(x, t.id)).toBe("closing");
    const o = await x.db.select().from(s.orders);
    expect(o.map((r) => r.purpose).sort()).toEqual(["entry", "exit", "stop"]);
    const log = (await x.db.select().from(s.state_transitions)).filter((r) => r.machine === "trade" && r.entity_id === t.id).map((r) => r.to_state);
    expect(log).toEqual(["submitted", "open", "closing"]) // the seeded row has no creation audit;
  });

  it("timeout after the broker accepted: one order at the broker, one send recorded, trade submitted", async () => {
    const x = await make();
    const t = await seedTrade(x.db, "T1", "AAPL", "planned");
    x.sim.failNext("placeOrder", "timeout_after_accept");
    const r = await submitOrder({ purpose: "entry", tradeId: t.id, riskPass: riskPass(10, 50, x.clock.now()) }, await x.mkCtx({ tradeIds: [t.id] }));
    expect(r).toMatchObject({ sent: true });
    expect(await x.sim.listOrders({ status: "all" })).toHaveLength(1);
    const [o] = await x.db.select().from(s.orders);
    expect(o).toMatchObject({ send_attempts: 1, client_order_id: clientOrderId("T1", "B") });
    expect(await status(x, t.id)).toBe("submitted");
  });

  it("timeout before the broker accepted: lookup finds nothing, the same ID is sent again, one order exists", async () => {
    const x = await make();
    const t = await seedTrade(x.db, "T1", "AAPL", "planned");
    x.sim.failNext("placeOrder", "timeout_before_accept");
    expect(await submitOrder({ purpose: "entry", tradeId: t.id, riskPass: riskPass(10, 50, x.clock.now()) }, await x.mkCtx({ tradeIds: [t.id] }))).toMatchObject({ sent: true });
    expect(await x.sim.listOrders({ status: "all" })).toHaveLength(1);
    expect((await x.db.select().from(s.orders))[0].send_attempts).toBe(2); // retries count toward the daily limit
  });

  it("lookup also fails: throws OrderOutcomeUnknownError, row stays pending_submit, trade stays planned, nothing sent twice", async () => {
    const x = await make();
    const t = await seedTrade(x.db, "T1", "AAPL", "planned");
    x.sim.failNext("placeOrder", "timeout_after_accept");
    const ctx = await x.mkCtx({ tradeIds: [t.id] });
    // the gate's own "ID unused" look-up passes once; every look-up after the lost reply fails
    vi.spyOn(x.sim, "getOrderByClientId").mockResolvedValueOnce(null).mockRejectedValue(new TimeoutError("alpaca", "down"));
    await expect(submitOrder({ purpose: "entry", tradeId: t.id, riskPass: riskPass(10, 50, x.clock.now()) }, ctx)).rejects.toBeInstanceOf(OrderOutcomeUnknownError);
    expect((await x.db.select().from(s.orders))[0].status).toBe("pending_submit");
    expect(await status(x, t.id)).toBe("planned");
  });

  it("a second submit for the same trade (duplicate job) sends nothing more", async () => {
    const x = await make();
    const t = await seedTrade(x.db, "T1", "AAPL", "planned");
    const intent = { purpose: "entry" as const, tradeId: t.id, riskPass: riskPass(10, 50, x.clock.now()) };
    const ctx = await x.mkCtx({ tradeIds: [t.id] });
    expect(await submitOrder(intent, ctx)).toMatchObject({ sent: true });
    expect(await submitOrder(intent, ctx)).toMatchObject({ sent: false, rule: "G4_trade_state" });
    expect(await x.sim.listOrders({ status: "all" })).toHaveLength(1);
  });

  it("permanent broker refusal of a buy: trade rejected (broker_error), no retry, risk event, refusedBy broker", async () => {
    const x = await make();
    const t = await seedTrade(x.db, "T1", "AAPL", "planned");
    x.sim.failNext("placeOrder", 403);
    const r = await submitOrder({ purpose: "entry", tradeId: t.id, riskPass: riskPass(10, 50, x.clock.now()) }, await x.mkCtx({ tradeIds: [t.id] }));
    expect(r).toMatchObject({ sent: false, refusedBy: "broker" });
    expect(await status(x, t.id)).toBe("rejected");
    const [tr] = (await x.db.select().from(s.state_transitions)).filter((a) => a.to_state === "rejected");
    expect(tr.reason).toMatch(/^broker_error/);
    expect((await x.db.select().from(s.risk_events)).some((e) => e.rule_id === "broker_refused")).toBe(true);
    expect((await x.db.select().from(s.orders))[0]).toMatchObject({ status: "rejected", send_attempts: 1 });
  });

  it("permanent refusal of an exit: trade stays open, high risk event, next try uses a suffixed ID", async () => {
    const x = await make();
    const { buy } = await import("./_sim-utils");
    await x.sim.placeOrder(buy("T1", 10)); await x.sim.getAccount();
    const t = await seedTrade(x.db, "T1", "AAPL", "open", { entry_qty: 10, entry_price: 50 });
    const ctx = await x.mkCtx({ tradeIds: [t.id] });
    const exit = { purpose: "exit" as const, tradeId: t.id, reason: "time_limit" as const, reasonText: "d3" };
    x.sim.failNext("placeOrder", 403);
    expect(await submitOrder(exit, ctx)).toMatchObject({ sent: false, refusedBy: "broker" });
    expect(await status(x, t.id)).toBe("open");
    expect((await x.db.select().from(s.risk_events)).find((e) => e.rule_id === "broker_refused")?.severity).toBe("high");
    expect(await submitOrder(exit, ctx)).toMatchObject({ sent: true, clientOrderId: clientOrderId("T1", "S", 2) });
  });

  it("the breaker trips at the daily limit through real sends, and the trip is stored", async () => {
    const x = await setup({ brakeEnv: { MAX_ORDERS_PER_DAY: "2" } }); open.push(x);
    const a = await seedTrade(x.db, "T1", "AAPL", "planned");
    const b = await seedTrade(x.db, "T2", "MSFT", "planned");
    const ctx = await x.mkCtx({ tradeIds: [a.id, b.id] });
    await submitOrder({ purpose: "entry", tradeId: a.id, riskPass: riskPass(1, 50, x.clock.now()) }, ctx);
    await submitOrder({ purpose: "entry", tradeId: b.id, riskPass: riskPass(1, 100, x.clock.now()) }, ctx);
    expect((await loadActiveBrakes(x.db)).map((k) => k.brake)).toEqual(["order_breaker"]); // 2 sends = limit 2
    const c = await seedTrade(x.db, "T3", "NVDA", "planned");
    expect(await submitOrder({ purpose: "entry", tradeId: c.id, riskPass: riskPass(1, 10, x.clock.now()) }, await x.mkCtx({ tradeIds: [c.id] }, { activeBrakes: await loadActiveBrakes(x.db) }))).toMatchObject({ rule: "G6_brake_active" });
  });
});
