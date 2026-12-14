// Order gate rules G1 to G9 (docs/ARCHITECTURE.md 4.1, 13.1): each refused and each allowed.
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { clientOrderId } from "@/lib/broker/order-ids";
import * as s from "@/lib/db/schema";
import { submitOrder, type GateResult } from "@/lib/safety/order-gate";
import { riskPass, seedTrade, setup, type Setup } from "./_gate-utils";

const open: Setup[] = [];
afterAll(() => Promise.all(open.map((x) => x.client.close())));
const make = async (o?: Parameters<typeof setup>[0]) => { const x = await setup(o); open.push(x); return x; };
const rule = (r: GateResult) => (r.sent === false && r.refusedBy === "gate" ? r.rule : r.sent ? "sent" : "broker");
const events = (db: Setup["db"]) => db.select().from(s.risk_events);

async function planned(x: Setup, code = "T1", ticker = "AAPL") {
  const t = await seedTrade(x.db, code, ticker, "planned");
  return { t, intent: { purpose: "entry" as const, tradeId: t.id, riskPass: riskPass(10, 50, x.clock.now()) } };
}
describe("entry: allowed and refused", () => {
  it("allowed: sends one market buy, writes the order row, moves planned -> submitted", async () => {
    const x = await make();
    const { t, intent } = await planned(x);
    const r = await submitOrder(intent, await x.mkCtx({ tradeIds: [t.id] }));
    expect(r).toMatchObject({ sent: true, clientOrderId: clientOrderId("T1", "B") });
    const [o] = await x.db.select().from(s.orders);
    expect(o).toMatchObject({ purpose: "entry", side: "buy", qty: 10, type: "market", time_in_force: "day", send_attempts: 1 });
    expect(o.alpaca_order_id).toBeTruthy();
    const [tr] = await x.db.select().from(s.trades).where(eq(s.trades.id, t.id));
    expect(tr).toMatchObject({ status: "submitted", entry_client_order_id: clientOrderId("T1", "B"), entry_qty: 10 });
    const trans = await x.db.select().from(s.state_transitions);
    expect(trans.map((a) => a.to_state)).toContain("submitted");
  });
  it("G1: a live look-alike address is refused and nothing is sent", async () => {
    const x = await make();
    const { t, intent } = await planned(x);
    for (const url of ["https://api.alpaca.markets", "https://paper-api.alpaca.markets.evil.test", "http://paper-api.alpaca.markets", undefined]) {
      const ctx = await x.mkCtx({ tradeIds: [t.id] }, { broker: Object.assign(Object.create(x.sim), { kind: "alpaca_paper" }), env: { ALPACA_BASE_URL: url, TRADING_ENABLED: true, DRY_RUN: false, SIMULATION_MODE: false } });
      expect(rule(await submitOrder(intent, ctx)), String(url)).toBe("G1_not_paper");
    }
    expect(await x.db.select().from(s.orders)).toEqual([]);
    expect((await events(x.db)).every((e) => e.rule_id === "G1_not_paper")).toBe(true);
  });
  it("G1: the simulation broker outside simulation mode is refused", async () => {
    const x = await make();
    const { t, intent } = await planned(x);
    const ctx = await x.mkCtx({ tradeIds: [t.id] });
    expect(rule(await submitOrder(intent, { ...ctx, env: { ...ctx.env, SIMULATION_MODE: false } }))).toBe("G1_not_paper");
  });
  it("G2: DRY_RUN blocks the buy, and an exit too", async () => {
    const x = await make();
    const { t, intent } = await planned(x);
    const ctx = await x.mkCtx({ tradeIds: [t.id] });
    expect(rule(await submitOrder(intent, { ...ctx, env: { ...ctx.env, DRY_RUN: true } }))).toBe("G2_dry_run");
    expect(await x.db.select().from(s.orders)).toEqual([]);
  });
  it("G3: TRADING_ENABLED off refuses a buy", async () => {
    const x = await make();
    const { t, intent } = await planned(x);
    const ctx = await x.mkCtx({ tradeIds: [t.id] });
    expect(rule(await submitOrder(intent, { ...ctx, env: { ...ctx.env, TRADING_ENABLED: false } }))).toBe("G3_trading_disabled");
    const [e] = await events(x.db);
    expect(e).toMatchObject({ rule_id: "G3_trading_disabled", ticker: "AAPL", severity: "medium" });
  });
  it("G4: a buy for a trade that is not planned is refused", async () => {
    const x = await make();
    for (const st of ["submitted", "open", "closed", "rejected"]) {
      const t = await seedTrade(x.db, `S${st}`, st.slice(0, 4).toUpperCase().padEnd(3, "X"), st, st === "rejected" ? {} : { entry_qty: 1 });
      const r = await submitOrder({ purpose: "entry", tradeId: t.id, riskPass: riskPass(1, 50, x.clock.now()) }, await x.mkCtx({ tradeIds: [t.id] }));
      expect(rule(r), st).toBe("G4_trade_state");
    }
    expect(await x.db.select().from(s.orders)).toEqual([]);
  });
  it("G4: an unknown trade id is refused", async () => {
    const x = await make();
    expect(rule(await submitOrder({ purpose: "entry", tradeId: 999, riskPass: riskPass(1, 50, x.clock.now()) }, await x.mkCtx({ tradeIds: [999] })))).toBe("G4_trade_state");
  });
  it("G5: a client order ID already in the orders table is refused", async () => {
    const x = await make();
    const { t, intent } = await planned(x);
    await x.db.insert(s.orders).values({ client_order_id: clientOrderId("T1", "B"), trade_id: t.id, side: "buy", qty: 10, type: "market", status: "canceled", purpose: "entry" });
    expect(rule(await submitOrder(intent, await x.mkCtx({ tradeIds: [t.id] })))).toBe("G5_order_id_used");
  });
  it("G5: an ID the broker already knows (database row missing) is refused", async () => {
    const x = await make();
    const { t, intent } = await planned(x);
    const { buy } = await import("../simulation/_sim-utils");
    await x.sim.placeOrder(buy("T1", 10));
    expect(rule(await submitOrder(intent, await x.mkCtx({ tradeIds: [t.id] })))).toBe("G5_order_id_used");
  });
  it("G6: a blank or invalid brake blocks a buy; an active brake blocks a buy", async () => {
    for (const bad of [undefined, "", "abc", "-1"]) {
      const x = await make({ brakeEnv: { MAX_ORDERS_PER_DAY: bad } });
      const { t, intent } = await planned(x);
      expect(rule(await submitOrder(intent, await x.mkCtx({ tradeIds: [t.id] }))), String(bad)).toBe("G6_brake_active");
    }
    const x = await make();
    const { t, intent } = await planned(x);
    const ctx = await x.mkCtx({ tradeIds: [t.id] });
    expect(rule(await submitOrder(intent, { ...ctx, activeBrakes: [{ id: 1, brake: "halt", at: x.clock.now(), detail: {} }] }))).toBe("G6_brake_active");
  });
  it("G7: stale or missing Alpaca data, old risk pass, order above cash, above 10% of equity", async () => {
    const x = await make();
    const { t } = await planned(x);
    const ctx = await x.mkCtx({ tradeIds: [t.id] });
    const go = (riskP: ReturnType<typeof riskPass>, c = ctx) => submitOrder({ purpose: "entry", tradeId: t.id, riskPass: riskP }, c);
    expect(rule(await go(riskPass(10, 50, x.clock.now()), { ...ctx, recon: null }))).toBe("G7_risk_check_stale");
    expect(rule(await go(riskPass(10, 50, new Date(x.clock.now().getTime() - 120_001))))).toBe("G7_risk_check_stale");
    expect(rule(await go(riskPass(10, 50, new Date(x.clock.now().getTime() - 120_000))))).toBe("sent"); // exactly 120 s is still fresh
  });
  it("G7: order above cash is refused even if buying power would allow it; above 10% of equity is refused", async () => {
    const x = await make();
    const { t } = await planned(x);
    const ctx = await x.mkCtx({ tradeIds: [t.id] });
    const go = (qty: number, price: number, c = ctx) => submitOrder({ purpose: "entry", tradeId: t.id, riskPass: riskPass(qty, price, x.clock.now()) }, c);
    expect(rule(await go(300, 50))).toBe("G7_risk_check_stale"); // 15,000 is above 10% of 100,000
    const low = { ...ctx, recon: { ...ctx.recon!, account: { ...ctx.recon!.account, cash: 100 } } };
    expect(rule(await go(10, 50, low))).toBe("G7_risk_check_stale"); // 500 > cash 100
    expect(rule(await go(10, 50, { ...ctx, recon: { ...ctx.recon!, buysAllowed: false } }))).toBe("G7_risk_check_stale");
  });
  it("G9: outside the run plan is refused; the daily count at the limit refuses a buy and trips the breaker", async () => {
    const x = await make({ brakeEnv: { MAX_ORDERS_PER_DAY: "3" } });
    const a = await planned(x, "T1", "AAPL");
    expect(rule(await submitOrder(a.intent, await x.mkCtx({ tradeIds: [] })))).toBe("G9_breaker");
    // three prior send attempts today
    await x.db.insert(s.orders).values({ client_order_id: "ANCH-Z1-B", side: "buy", qty: 1, type: "market", status: "filled", send_attempts: 3, created_at: x.clock.now() });
    expect(rule(await submitOrder(a.intent, await x.mkCtx({ tradeIds: [a.t.id] })))).toBe("G9_breaker");
    const brakes = await x.db.select().from(s.brake_events);
    expect(brakes.filter((b) => b.brake === "order_breaker").length).toBeGreaterThan(0);
    expect((await events(x.db)).some((e) => e.rule_id === "brake_order_breaker" && e.severity === "high")).toBe(true);
  });
});

describe("decisions A to C: closing sales and stops are never blocked by switches, brakes or the count", () => {
  async function openPosition(x: Setup, code: string, ticker = "AAPL") {
    const { buy } = await import("../simulation/_sim-utils");
    await x.sim.placeOrder(buy(code, 10, ticker));
    await x.sim.getAccount();
    return seedTrade(x.db, code, ticker, "open", { entry_qty: 10, entry_price: 50, stop_price: 47, entry_client_order_id: clientOrderId(code, "B") });
  }
  it("trading off: the buy is refused and the sell is allowed", async () => {
    const x = await make();
    const { t, intent } = await planned(x, "T2", "MSFT");
    const open = await openPosition(x, "T1");
    const ctx = await x.mkCtx({ tradeIds: [t.id, open.id] });
    const off = { ...ctx, env: { ...ctx.env, TRADING_ENABLED: false } };
    expect(rule(await submitOrder(intent, off))).toBe("G3_trading_disabled");
    const r = await submitOrder({ purpose: "exit", tradeId: open.id, reason: "time_limit", reasonText: "day 3" }, off);
    expect(r).toMatchObject({ sent: true });
    const [tr] = await x.db.select().from(s.trades).where(eq(s.trades.id, open.id));
    expect(tr).toMatchObject({ status: "closing", exit_reason_code: "time_limit", exit_client_order_id: clientOrderId("T1", "S"), exit_qty: 10 });
  });
  it("blank brake and active brakes and tripped breaker: buy refused, sell and stop allowed", async () => {
    const x = await make({ brakeEnv: { MAX_ORDERS_PER_DAY: "" } });
    const open = await openPosition(x, "T1");
    const brakes = [{ id: 1, brake: "order_breaker" as const, at: x.clock.now(), detail: {} }, { id: 2, brake: "halt" as const, at: x.clock.now(), detail: {} }];
    const ctx = { ...(await x.mkCtx({ tradeIds: [open.id] })), activeBrakes: brakes };
    expect(rule(await submitOrder({ purpose: "stop", tradeId: open.id }, ctx))).toBe("sent");
    const r = await submitOrder({ purpose: "exit", tradeId: open.id, reason: "stop_loss", reasonText: "x" }, ctx);
    expect(r).toMatchObject({ sent: true });
  });
  it("breaker at the daily limit (100): exits and stops still go", async () => {
    const x = await make();
    const open = await openPosition(x, "T1");
    await x.db.insert(s.orders).values({ client_order_id: "ANCH-Z1-B", side: "buy", qty: 1, type: "market", status: "filled", send_attempts: 100, created_at: x.clock.now() });
    const ctx = await x.mkCtx({ tradeIds: [open.id] });
    expect(rule(await submitOrder({ purpose: "stop", tradeId: open.id }, ctx))).toBe("sent");
    const { t, intent } = await planned(x, "T9", "MSFT");
    expect(rule(await submitOrder(intent, await x.mkCtx({ tradeIds: [t.id] })))).toBe("G9_breaker");
    expect(await submitOrder({ purpose: "exit", tradeId: open.id, reason: "time_limit", reasonText: "x" }, ctx)).toMatchObject({ sent: true });
  });
  it("G2 and G1 still block exits; G4: sell of a planned trade refused", async () => {
    const x = await make();
    const open = await openPosition(x, "T1");
    const ctx = await x.mkCtx({ tradeIds: [open.id] });
    const exit = { purpose: "exit" as const, tradeId: open.id, reason: "time_limit" as const, reasonText: "x" };
    expect(rule(await submitOrder(exit, { ...ctx, env: { ...ctx.env, DRY_RUN: true } }))).toBe("G2_dry_run");
    expect(rule(await submitOrder(exit, { ...ctx, env: { ...ctx.env, SIMULATION_MODE: false } }))).toBe("G1_not_paper");
    const p = await seedTrade(x.db, "T5", "MSFT", "planned");
    expect(rule(await submitOrder({ ...exit, tradeId: p.id }, await x.mkCtx({ tradeIds: [p.id] })))).toBe("G4_trade_state");
    const e = (await events(x.db)).find((r) => r.rule_id === "G2_dry_run");
    expect(e?.severity).toBe("high"); // a blocked closing order is serious
  });
});

describe("G8 and cancel-before-sell", () => {
  it("exit cancels the open stop first, then sells the position quantity", async () => {
    const x = await make();
    const { buy } = await import("../simulation/_sim-utils");
    await x.sim.placeOrder(buy("T1", 10)); await x.sim.getAccount();
    const t = await seedTrade(x.db, "T1", "AAPL", "open", { entry_qty: 10, entry_price: 50, stop_price: 47 });
    const ctx = await x.mkCtx({ tradeIds: [t.id] });
    expect(await submitOrder({ purpose: "stop", tradeId: t.id }, ctx)).toMatchObject({ sent: true, clientOrderId: clientOrderId("T1", "STP") });
    const [st] = await x.db.select().from(s.orders).where(eq(s.orders.purpose, "stop"));
    expect(st).toMatchObject({ side: "sell", type: "stop", time_in_force: "gtc", stop_price: 47, qty: 10 });
    const r = await submitOrder({ purpose: "exit", tradeId: t.id, reason: "time_limit", reasonText: "d3" }, ctx);
    expect(r).toMatchObject({ sent: true });
    expect((await x.sim.getOrderByClientId(clientOrderId("T1", "STP")))?.status).toBe("canceled");
    await x.sim.getAccount();
    expect(await x.sim.getPositions()).toEqual([]);
  });
  it("a stop that filled first: nothing to sell, refused G8", async () => {
    const x = await make();
    const { buy } = await import("../simulation/_sim-utils");
    await x.sim.placeOrder(buy("T1", 10)); await x.sim.getAccount();
    const t = await seedTrade(x.db, "T1", "AAPL", "open", { entry_qty: 10, entry_price: 50, stop_price: 47 });
    const ctx = await x.mkCtx({ tradeIds: [t.id] });
    await submitOrder({ purpose: "stop", tradeId: t.id }, ctx);
    x.sim.setPrice("AAPL", 40); await x.sim.getAccount(); // stop fills
    const r = await submitOrder({ purpose: "exit", tradeId: t.id, reason: "time_limit", reasonText: "d3" }, ctx);
    expect(rule(r)).toBe("G8_quantity");
  });
  it("G8: stop above the position, no position, a second live stop, no stop price", async () => {
    const x = await make();
    const { buy } = await import("../simulation/_sim-utils");
    await x.sim.placeOrder(buy("T1", 5)); await x.sim.getAccount();
    const t = await seedTrade(x.db, "T1", "AAPL", "open", { entry_qty: 10, entry_price: 50, stop_price: 47 });
    const ctx = await x.mkCtx({ tradeIds: [t.id] }); // reconcile sets the trade to Alpaca's 5 ...
    await x.db.update(s.trades).set({ entry_qty: 10 }).where(eq(s.trades.id, t.id)); // ... so put the bad number back
    expect(rule(await submitOrder({ purpose: "stop", tradeId: t.id }, ctx))).toBe("G8_quantity"); // 10 > 5
    const m = await seedTrade(x.db, "T3", "MSFT", "open", { entry_qty: 5, entry_price: 100, stop_price: 95 });
    expect(rule(await submitOrder({ purpose: "stop", tradeId: m.id }, await x.mkCtx({ tradeIds: [m.id] })))).toBe("G8_quantity"); // no position
    const np = await seedTrade(x.db, "T4", "NVDA", "open", { entry_qty: 5, entry_price: 100 });
    expect(rule(await submitOrder({ purpose: "stop", tradeId: np.id }, await x.mkCtx({ tradeIds: [np.id] })))).toBe("G4_trade_state");
  });
  it("a second stop while one is live is refused (G4)", async () => {
    const x = await make();
    const { buy } = await import("../simulation/_sim-utils");
    await x.sim.placeOrder(buy("T1", 10)); await x.sim.getAccount();
    const t = await seedTrade(x.db, "T1", "AAPL", "open", { entry_qty: 10, entry_price: 50, stop_price: 47 });
    const ctx = await x.mkCtx({ tradeIds: [t.id] });
    expect(rule(await submitOrder({ purpose: "stop", tradeId: t.id }, ctx))).toBe("sent");
    expect(rule(await submitOrder({ purpose: "stop", tradeId: t.id }, ctx))).toBe("G4_trade_state");
  });
});

describe("G7 uses the active rule version's limit (spec 11.3)", () => {
  it("limit raised to 15 allows a 12% buy; a buy above the active limit is refused; the ceiling is 20", async () => {
    const go = async (code: string, qty: number, hardCapPct?: number) => {
      const x = await make(); // fresh database: one live trade per ticker
      const t = await seedTrade(x.db, code, "AAPL", "planned");
      const ctx = await x.mkCtx({ tradeIds: [t.id] }, { hardCapPct });
      return rule(await submitOrder({ purpose: "entry", tradeId: t.id, riskPass: riskPass(qty, 50, x.clock.now()) }, ctx));
    };
    expect(await go("C1", 240, 15)).toBe("sent"); // 12,000 of 100,000 = 12%
    expect(await go("C2", 340, 15)).toBe("G7_risk_check_stale"); // 17%
    expect(await go("C3", 240)).toBe("G7_risk_check_stale"); // no limit passed: 10%
    expect(await go("C4", 420, 50)).toBe("G7_risk_check_stale"); // 21% even if a caller passes 50
  });
});

describe("a buy that Alpaca filled lets the stop go out after reconcile (H3)", () => {
  it("planned -> submitted -> (reconcile) open -> stop sent", async () => {
    const x = await make();
    const { t, intent } = await planned(x);
    await x.db.update(s.trades).set({ stop_price: 45 }).where(eq(s.trades.id, t.id));
    expect(rule(await submitOrder(intent, await x.mkCtx({ tradeIds: [t.id] })))).toBe("sent");
    await x.sim.getAccount(); // the sim fills the market buy
    const ctx = await x.mkCtx({ tradeIds: [t.id] }); // runs reconcile
    const [tr] = await x.db.select().from(s.trades).where(eq(s.trades.id, t.id));
    expect(tr).toMatchObject({ status: "open", entry_qty: 10 });
    expect(rule(await submitOrder({ purpose: "stop", tradeId: t.id }, ctx))).toBe("sent");
  });
});
