// QA (independent): settleTrade edges the builder tests skip. Uses the builder's own helpers pattern.
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { clientOrderId } from "@/lib/broker/order-ids";
import { reconcile } from "@/lib/broker/reconcile";
import type { BrokerOrder } from "@/lib/broker/types";
import * as s from "@/lib/db/schema";
import { buy } from "../simulation/_sim-utils";
import { seedTrade, setup, type Setup } from "./_gate-utils";

const xs: Setup[] = [];
afterAll(() => Promise.all(xs.map((x) => x.client.close())));
const make = async () => { const x = await setup(); xs.push(x); return x; };
const withOrders = (x: Setup, orders: BrokerOrder[], pos?: unknown[]) => new Proxy(x.sim, { get: (o, p) => p === "getPositions" && pos ? async () => pos : p === "listOrders" ? async () => orders : p === "getOrderByClientId" ? async (id: string) => orders.find((q) => q.clientOrderId === id) ?? null : typeof (o as never)[p] === "function" ? ((o as never)[p] as () => unknown).bind(o) : (o as never)[p] });
const row = async (x: Setup, code: string) => (await x.db.select().from(s.trades).where(eq(s.trades.trade_code, code)))[0];

describe("settleTrade edges", () => {
  it("buy ended 'canceled' after a partial fill: the shares are held, trade goes open with the filled quantity", async () => {
    const x = await make();
    await seedTrade(x.db, "T1", "AAPL", "submitted", { entry_client_order_id: clientOrderId("T1", "B"), entry_qty: 10 });
    const o = await x.sim.placeOrder(buy("T1", 10));
    await reconcile({ broker: withOrders(x, [{ ...o, status: "canceled", filledQty: 4, filledAvgPrice: 50 }], (await x.sim.getPositions()).map((q) => ({ ...q, qty: 4, marketValue: 200 }))), db: x.db, clock: x.clock });
    expect(await row(x, "T1")).toMatchObject({ status: "open", entry_qty: 4, entry_price: 50 });
  });
  it("sell filled for only part of the quantity: trade stays closing, no exit price, no pnl", async () => {
    const x = await make();
    await seedTrade(x.db, "T1", "AAPL", "closing", { entry_qty: 10, entry_price: 48, exit_client_order_id: clientOrderId("T1", "S") });
    const base = await x.sim.placeOrder(buy("T1", 10));
    const sell = { ...base, clientOrderId: clientOrderId("T1", "S"), side: "sell" as const, qty: 10, status: "partially_filled" as const, filledQty: 6, filledAvgPrice: 51 };
    await reconcile({ broker: withOrders(x, [sell]), db: x.db, clock: x.clock });
    expect(await row(x, "T1")).toMatchObject({ status: "closing", exit_price: null, pnl_usd: null });
  });
  it("sell reported 'filled' with filledQty 7 of 10: not closed (closes only when fully filled, D2)", async () => {
    const x = await make();
    await seedTrade(x.db, "T1", "AAPL", "closing", { entry_qty: 10, entry_price: 48, exit_client_order_id: clientOrderId("T1", "S") });
    const base = await x.sim.placeOrder(buy("T1", 10));
    await reconcile({ broker: withOrders(x, [{ ...base, clientOrderId: clientOrderId("T1", "S"), side: "sell", qty: 10, status: "filled", filledQty: 7, filledAvgPrice: 51 }]), db: x.db, clock: x.clock });
    expect((await row(x, "T1")).status).toBe("closing");
  });
  it("a loss is a negative pnl and a negative pct (closed at a loss is still closed)", async () => {
    const x = await make();
    await seedTrade(x.db, "T1", "AAPL", "closing", { entry_qty: 10, entry_price: 50, exit_client_order_id: clientOrderId("T1", "S") });
    const base = await x.sim.placeOrder(buy("T1", 10));
    await reconcile({ broker: withOrders(x, [{ ...base, clientOrderId: clientOrderId("T1", "S"), side: "sell", qty: 10, status: "filled", filledQty: 10, filledAvgPrice: 45 }]), db: x.db, clock: x.clock });
    expect(await row(x, "T1")).toMatchObject({ status: "closed", pnl_usd: -50, pnl_pct: -10 });
  });
});
