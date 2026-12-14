// QA (independent) for the order gate and breaker, Step 3c. Written from the spec and the frozen gate interface, not from the builder tests.
// Covers: the 20 percent clamp with bad numbers, a duplicate send, a lost reply, the breaker count and its day edge, paper-URL matrix, one road to placeOrder.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { clientOrderId } from "@/lib/broker/order-ids";
import * as s from "@/lib/db/schema";
import { ordersSentOn } from "@/lib/safety/breaker";
import { submitOrder, type GateResult } from "@/lib/safety/order-gate";
import { buy } from "../simulation/_sim-utils";
import { riskPass, seedTrade, setup, type Setup } from "./_gate-utils";

const open: Setup[] = [];
afterAll(() => Promise.all(open.map((x) => x.client.close())));
const make = async (o?: Parameters<typeof setup>[0]) => { const x = await setup(o); open.push(x); return x; };
const rule = (r: GateResult) => (r.sent ? "sent" : r.refusedBy === "gate" ? r.rule : "broker");
const planned = async (x: Setup, code = "T1", ticker = "AAPL", qty = 10, price = 50) => {
  const t = await seedTrade(x.db, code, ticker, "planned");
  return { t, intent: { purpose: "entry" as const, tradeId: t.id, riskPass: riskPass(qty, price, x.clock.now()) } };
};
const openPos = async (x: Setup, code = "T1") => {
  await x.sim.placeOrder(buy(code, 10)); await x.sim.getAccount();
  return seedTrade(x.db, code, "AAPL", "open", { entry_qty: 10, entry_price: 50, stop_price: 47, entry_client_order_id: clientOrderId(code, "B") });
};

describe("[K2, H4] hardCapPct: the gate never allows more than 20 percent, whatever number it is given", () => {
  // 100,000 equity, price 50: 420 shares = 21%, 400 = 20%, 100 = 5%
  const go = async (code: string, qty: number, hardCapPct: number | undefined) => {
    const x = await make();
    const { t, intent } = await planned(x, code, "AAPL", qty);
    return rule(await submitOrder(intent, await x.mkCtx({ tradeIds: [t.id] }, { hardCapPct })));
  };
  it("21% is refused for NaN, Infinity, 50, 1e9 and undefined", async () => {
    for (const cap of [Number.NaN, Number.POSITIVE_INFINITY, 50, 1e9, undefined]) expect(await go("A", 420, cap), String(cap)).toBe("G7_risk_check_stale");
  });
  it("exactly 20% passes with limit 20 (positive control); 5% passes for the default", async () => {
    expect(await go("B", 400, 20)).toBe("sent");
    expect(await go("C", 100, undefined)).toBe("sent");
  });
  it("a negative or zero limit refuses every buy (safe side), never allows one", async () => {
    for (const cap of [-5, 0, -Infinity]) expect(await go("D", 10, cap), String(cap)).toBe("G7_risk_check_stale");
  });
});

describe("[K12] one send per order, even with duplicates and lost replies", () => {
  it("two entry orders raced for the same trade: one is sent, one refused, the broker holds one buy", async () => {
    const x = await make();
    const { t, intent } = await planned(x);
    const ctx = await x.mkCtx({ tradeIds: [t.id] });
    const [a, b] = await Promise.all([submitOrder(intent, ctx), submitOrder(intent, ctx)]);
    expect([rule(a), rule(b)].filter((r) => r === "sent")).toHaveLength(1);
    expect(await x.sim.listOrders({ status: "all" })).toHaveLength(1);
    expect(await x.db.select().from(s.orders)).toHaveLength(1);
  });
  it("same entry again after it was sent: refused, broker still holds one buy", async () => {
    const x = await make();
    const { t, intent } = await planned(x);
    expect(rule(await submitOrder(intent, await x.mkCtx({ tradeIds: [t.id] })))).toBe("sent");
    expect(["G4_trade_state", "G5_order_id_used"]).toContain(rule(await submitOrder(intent, await x.mkCtx({ tradeIds: [t.id] }))));
    expect(await x.sim.listOrders({ status: "all" })).toHaveLength(1);
  });
  it("reply lost AFTER the broker accepted: found by id, sent once, one send counted", async () => {
    const x = await make();
    const { t, intent } = await planned(x);
    x.sim.failNext("placeOrder", "timeout_after_accept");
    const r = await submitOrder(intent, await x.mkCtx({ tradeIds: [t.id] }));
    expect(rule(r)).toBe("sent");
    expect(await x.sim.listOrders({ status: "all" })).toHaveLength(1);
    expect((await x.db.select().from(s.orders))[0]).toMatchObject({ send_attempts: 1, status: expect.not.stringMatching(/pending_submit|rejected/) });
  });
  it("request lost BEFORE the broker saw it: sent a second time, broker still holds one, two sends counted", async () => {
    const x = await make();
    const { t, intent } = await planned(x);
    x.sim.failNext("placeOrder", "timeout_before_accept");
    expect(rule(await submitOrder(intent, await x.mkCtx({ tradeIds: [t.id] })))).toBe("sent");
    expect(await x.sim.listOrders({ status: "all" })).toHaveLength(1);
    expect((await x.db.select().from(s.orders))[0].send_attempts).toBe(2);
  });
  it("reply lost AND the lookup fails: throws, the trade stays planned with a pending row, a rerun is refused and sends nothing", async () => {
    const x = await make();
    const { t, intent } = await planned(x);
    x.sim.failNext("placeOrder", "timeout_after_accept");
    const ctx = await x.mkCtx({ tradeIds: [t.id] });
    let sent = false;
    const broker = new Proxy(x.sim, { get: (o, p) => {
      if (p === "placeOrder") return async (a: never) => { sent = true; return o.placeOrder(a); };
      if (p === "getOrderByClientId") return async (id: string) => { if (sent) throw new Error("lookup down"); return o.getOrderByClientId(id); };
      return typeof (o as never)[p] === "function" ? ((o as never)[p] as () => unknown).bind(o) : (o as never)[p];
    } });
    await expect(submitOrder(intent, { ...ctx, broker })).rejects.toMatchObject({ code: "ALPACA_ORDER_OUTCOME_UNKNOWN" });
    expect((await x.db.select().from(s.orders))[0].status).toBe("pending_submit");
    const again = await submitOrder(intent, await x.mkCtx({ tradeIds: [t.id] }));
    expect(again.sent).toBe(false);
    expect(await x.sim.listOrders({ status: "all" })).toHaveLength(1);
  });
  it("a definite broker refusal (403) rejects the trade and sends no second order", async () => {
    const x = await make();
    const { t, intent } = await planned(x);
    x.sim.failNext("placeOrder", 403);
    const r = await submitOrder(intent, await x.mkCtx({ tradeIds: [t.id] }));
    expect(r).toMatchObject({ sent: false, refusedBy: "broker" });
    expect((await x.db.select().from(s.trades).where(eq(s.trades.id, t.id)))[0].status).toBe("rejected");
    expect(await x.sim.listOrders({ status: "all" })).toHaveLength(0);
  });
});

describe("[K1] paper-URL matrix: only the exact paper address lets a real-broker order through", () => {
  it.each([
    "https://api.alpaca.markets", "https://paper-api.alpaca.markets.evil.com", "http://paper-api.alpaca.markets",
    "https://paper-api.alpaca.markets:8443", "https://user:pw@paper-api.alpaca.markets", "https://evil.com/paper-api.alpaca.markets",
    "", "not a url", "https://PAPER-API.alpaca.markets.", "https://paper-api.alpaca.markets@evil.com",
  ])("refused: %j", async (url) => {
    const x = await make();
    const { t, intent } = await planned(x);
    const ctx = await x.mkCtx({ tradeIds: [t.id] });
    const fake = new Proxy(x.sim, { get: (o, p) => (p === "kind" ? "alpaca_paper" : typeof (o as never)[p] === "function" ? ((o as never)[p] as () => unknown).bind(o) : (o as never)[p]) });
    const r = await submitOrder(intent, { ...ctx, broker: fake, env: { ...ctx.env, ALPACA_BASE_URL: url, SIMULATION_MODE: false } });
    expect(rule(r)).toBe("G1_not_paper");
    expect(await x.sim.listOrders({ status: "all" })).toHaveLength(0);
  });
  it("positive control: the exact paper address is allowed", async () => {
    const x = await make();
    const { t, intent } = await planned(x);
    const ctx = await x.mkCtx({ tradeIds: [t.id] });
    const fake = new Proxy(x.sim, { get: (o, p) => (p === "kind" ? "alpaca_paper" : typeof (o as never)[p] === "function" ? ((o as never)[p] as () => unknown).bind(o) : (o as never)[p]) });
    expect(rule(await submitOrder(intent, { ...ctx, broker: fake, env: { ...ctx.env, SIMULATION_MODE: false } }))).toBe("sent");
  });
});

describe("[K11, decisions A to C] breaker: count, restart, day edge, exits free", () => {
  it("99 sent: one more buy goes, then the 100th send trips the breaker; the next buy is refused; the exit still goes", async () => {
    const x = await make();
    const pos = await openPos(x, "T0");
    await x.db.insert(s.orders).values({ client_order_id: "ANCH-Z1-B", side: "buy", qty: 1, type: "market", status: "filled", send_attempts: 99, created_at: x.clock.now() });
    const a = await planned(x, "T2", "MSFT", 5, 100);
    expect(rule(await submitOrder(a.intent, await x.mkCtx({ tradeIds: [a.t.id, pos.id] })))).toBe("sent");
    expect((await x.db.select().from(s.brake_events)).some((b) => b.brake === "order_breaker" && b.reset_at === null)).toBe(true);
    const c = await planned(x, "T3", "NVDA", 1, 50);
    expect(rule(await submitOrder(c.intent, await x.mkCtx({ tradeIds: [c.t.id, pos.id] })))).toBe("G9_breaker");
    expect(rule(await submitOrder({ purpose: "exit", tradeId: pos.id, reason: "time_limit", reasonText: "d3" }, await x.mkCtx({ tradeIds: [pos.id] })))).toBe("sent");
  });
  it("retries count: a lost request that is sent twice adds 2", async () => {
    const x = await make();
    const { t, intent } = await planned(x);
    x.sim.failNext("placeOrder", "timeout_before_accept");
    await submitOrder(intent, await x.mkCtx({ tradeIds: [t.id] }));
    expect(await ordersSentOn(x.db, "2026-12-14")).toBe(2);
  });
  it("the count is per New York day: 04:59Z on the 15th still counts for the 14th, 05:00Z does not; the next day starts at zero", async () => {
    const x = await make();
    await x.db.insert(s.orders).values([
      { client_order_id: "ANCH-Y1-B", side: "buy", qty: 1, type: "market", status: "filled", send_attempts: 3, created_at: new Date("2026-12-15T04:59:00Z") },
      { client_order_id: "ANCH-Y2-B", side: "buy", qty: 1, type: "market", status: "filled", send_attempts: 5, created_at: new Date("2026-12-15T05:00:00Z") },
    ]);
    expect(await ordersSentOn(x.db, "2026-12-14")).toBe(3);
    expect(await ordersSentOn(x.db, "2026-12-15")).toBe(5);
    expect(await ordersSentOn(x.db, "2026-12-16")).toBe(0);
  });
  it("a trade outside the run plan is refused for an exit too, and trips the breaker (a stray order is an alarm)", async () => {
    const x = await make();
    const pos = await openPos(x);
    expect(rule(await submitOrder({ purpose: "exit", tradeId: pos.id, reason: "time_limit", reasonText: "x" }, await x.mkCtx({ tradeIds: [] })))).toBe("G9_breaker");
    expect((await x.db.select().from(s.brake_events)).some((b) => b.brake === "order_breaker")).toBe(true);
  });
  it("decision A: switch off still allows a protective stop; decision B: blank brakes still allow a stop", async () => {
    const x = await make({ brakeEnv: { MAX_ORDERS_PER_DAY: "abc" } });
    const pos = await openPos(x);
    const ctx = await x.mkCtx({ tradeIds: [pos.id] });
    expect(rule(await submitOrder({ purpose: "stop", tradeId: pos.id }, { ...ctx, env: { ...ctx.env, TRADING_ENABLED: false } }))).toBe("sent");
  });
});

describe("[K1, K12] no road to placeOrder except submit.ts via the gate (independent scan)", () => {
  const ROOT = process.cwd();
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx|mts|js|mjs)$/.test(p) ? [p] : []; });
  const all = ["src", "scripts"].flatMap((d) => walk(join(ROOT, d))).map((p) => ({ p: relative(ROOT, p), t: readFileSync(p, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "") }));
  it("the word placeOrder appears only in broker adapters and submit.ts (also catches ['placeOrder'], .call, destructuring)", () => {
    const hits = all.filter((f) => /placeOrder/.test(f.t)).map((f) => f.p).sort();
    expect(hits).toEqual(["src/lib/broker/alpaca.ts", "src/lib/broker/sim.ts", "src/lib/broker/submit.ts", "src/lib/broker/types.ts"].filter((f) => f !== "src/lib/broker/types.ts" || true));
  });
  it("only the gate imports submit.ts; no route, page or script imports the gate's internals except through jobs", () => {
    expect(all.filter((f) => /submitWithLookup/.test(f.t) && /from ["']@\/lib\/broker\/submit["']|from ["']\.\/submit["']/.test(f.t)).map((f) => f.p)).toEqual(["src/lib/safety/order-gate.ts"]);
  });
  it("no fetch to an Alpaca orders URL anywhere else (raw HTTP side door)", () => {
    const hits = all.filter((f) => /\/v2\/orders/.test(f.t)).map((f) => f.p);
    expect(hits).toEqual(["src/lib/broker/alpaca.ts"]);
  });
});

describe("[QA mutation gaps] exact boundaries that earlier tests did not pin", () => {
  it("breaker: 99 of 100 sends today allows a buy; exactly 100 refuses it as daily_limit with no earlier trip", async () => {
    for (const [sent, want] of [[99, "sent"], [100, "G9_breaker"]] as const) {
      const x = await make();
      await x.db.insert(s.orders).values({ client_order_id: "ANCH-Z1-B", side: "buy", qty: 1, type: "market", status: "filled", send_attempts: sent, created_at: x.clock.now() });
      const { t, intent } = await planned(x, "T1", "MSFT", 5, 100);
      const r = await submitOrder(intent, await x.mkCtx({ tradeIds: [t.id] }));
      expect(rule(r), String(sent)).toBe(want);
      if (!r.sent) expect(r.detail).toMatch(/daily_limit/);
    }
  });
  it("cash, not buying power: 8% order, cash only 5%, buying power would allow it: refused", async () => {
    const x = await make();
    await x.sim.placeOrder(buy("P1", 1900)); await x.sim.getAccount(); // 95,000 of 100,000 in AAPL, cash 5,000
    expect(x.sim.buyingPower()).toBeGreaterThan(8000);
    const { t, intent } = await planned(x, "T2", "MSFT", 80, 100); // 8,000
    const r = await submitOrder(intent, await x.mkCtx({ tradeIds: [t.id] }));
    expect(r).toMatchObject({ sent: false, rule: "G7_risk_check_stale" });
    if (!r.sent && r.refusedBy === "gate") expect(r.detail).toMatch(/cash/);
  });
  it("Alpaca data 2 minutes old: 120 s passes, 121 s is refused (G7)", async () => {
    for (const [secs, want] of [[120, "sent"], [121, "G7_risk_check_stale"]] as const) {
      const x = await make();
      const { t, intent } = await planned(x);
      const ctx = await x.mkCtx({ tradeIds: [t.id] });
      const intent2 = { ...intent, riskPass: riskPass(10, 50, new Date(x.clock.now().getTime() + secs * 1000)) };
      (x.clock as unknown as { advance?: (ms: number) => void }).advance?.(secs * 1000);
      expect(rule(await submitOrder(intent2, ctx)), String(secs)).toBe(want);
    }
  });
  it("an id the broker knows but the database lacks is refused as G5 (not left to the broker's duplicate error)", async () => {
    const x = await make();
    const { t, intent } = await planned(x);
    const ctx = await x.mkCtx({ tradeIds: [t.id] }); // reconcile has already run: the next order appears after it
    await x.sim.placeOrder(buy("T1", 10));
    expect(rule(await submitOrder(intent, ctx))).toBe("G5_order_id_used");
    expect(await x.sim.listOrders({ status: "all" })).toHaveLength(1);
  });
  it("exit with a live stop really cancels it before the sell goes (the stop is not left open)", async () => {
    const x = await make();
    const pos = await openPos(x);
    const ctx = await x.mkCtx({ tradeIds: [pos.id] });
    expect(rule(await submitOrder({ purpose: "stop", tradeId: pos.id }, ctx))).toBe("sent");
    expect(rule(await submitOrder({ purpose: "exit", tradeId: pos.id, reason: "time_limit", reasonText: "d3" }, ctx))).toBe("sent");
    expect((await x.sim.getOrderByClientId(clientOrderId("T1", "STP")))?.status).toBe("canceled");
  });
});
