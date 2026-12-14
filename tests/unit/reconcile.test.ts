// Written by backend, to be reviewed. Reconcile against SimBroker and in-memory Postgres (T-REC-01 to T-REC-16).
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { reconcile } from "@/lib/broker/reconcile";
import { SimBroker } from "@/lib/broker/sim";
import type { BrokerAdapter, GatedOrder, Position } from "@/lib/broker/types";
import { clientOrderId } from "@/lib/broker/order-ids";
import * as s from "@/lib/db/schema";
import { createFakeClock } from "@/lib/market/clock";
import type { Db as NeonDb } from "@/lib/db/client";
import { freshDb } from "./_db-test-utils";

// In-memory database setup is slow under load; generous file-level timeout, no assertion changed.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

// Compile-time check only: the production database client can be passed to reconcile.
export const _productionDbFits = (db: NeonDb, broker: BrokerAdapter) => reconcile({ broker, db, clock: createFakeClock(new Date(0)) });

type Db = Awaited<ReturnType<typeof freshDb>>["db"];
const clients: PGlite[] = [];
afterAll(() => Promise.all(clients.map((c) => c.close())));

async function setup(prices: Record<string, number> = { AAPL: 50, MSFT: 100 }) {
  const { db, client } = await freshDb();
  clients.push(client);
  const clock = createFakeClock(new Date("2026-12-14T15:00:00Z"));
  const sim = new SimBroker({ clock, prices });
  return { db, clock, sim };
}

/** A broker that behaves like `b` except for the given methods (private fields rule out Object.create). */
const wrap = (b: BrokerAdapter, o: Partial<BrokerAdapter>): BrokerAdapter =>
  new Proxy(b, { get: (t, p) => (p in o ? (o as Record<string | symbol, unknown>)[p] : typeof (t as never)[p] === "function" ? ((t as never)[p] as () => unknown).bind(t) : (t as never)[p]) });

const gated = (o: unknown) => o as GatedOrder;
const buyOrder = (code: string, qty: number, symbol = "AAPL") =>
  gated({ kind: "entry_buy", symbol, qty, type: "market", timeInForce: "day", clientOrderId: clientOrderId(code, "B") });

async function seedTrade(db: Db, code: string, ticker: string, status: "open" | "submitted" | "closing", entryQty: number) {
  const [src] = await db.insert(s.sources).values({ name: "t", domain: `${code}.example`, tier: 1, base_trust: 0.5, current_trust: 0.5 }).returning();
  const [news] = await db.insert(s.news_items).values({ source_id: src.id, url: `https://${code}.example/a`, title: "t" }).returning();
  const [ev] = await db.insert(s.events).values({
    news_item_id: news.id, ticker, event_type: "earnings", direction: "bullish", materiality: 4, surprise: 3, confirmed: true,
    novelty: "new", priced_in: "low", summary: "s", prompt_version: "v1", model: "m",
  }).returning();
  const [t] = await db.insert(s.trades).values({
    trade_code: code, ticker, status, primary_event_id: ev.id, entry_reason: "because", entry_qty: entryQty, entry_client_order_id: clientOrderId(code, "B"),
  }).returning();
  return t;
}

const count = async (db: Db, table: typeof s.orders | typeof s.risk_events | typeof s.portfolio_snapshots | typeof s.trades) =>
  (await db.select().from(table)).length;

describe("reconcile: sync and idempotency", () => {
  it("T-REC-01: empty database, cash from Alpaca, nothing invented, safe to repeat", async () => {
    const { db, clock, sim } = await setup();
    const r = await reconcile({ broker: sim, db, clock });
    expect(r).toMatchObject({ status: "fresh", buysAllowed: true, account: { cash: 100000, equity: 100000 }, positions: [], discrepancies: [] });
    await reconcile({ broker: sim, db, clock });
    expect(await count(db, s.trades)).toBe(0);
    expect(await count(db, s.orders)).toBe(0);
    expect(await count(db, s.risk_events)).toBe(0);
    expect(await count(db, s.portfolio_snapshots)).toBe(2);
    const [snap] = await db.select().from(s.portfolio_snapshots).limit(1);
    expect(snap).toMatchObject({ cash: 100000, equity: 100000, positions_value: 0 });
  });

  it("T-REC-06 and 16: the cash returned is Alpaca's, and cash plus positions equals equity", async () => {
    const { db, clock, sim } = await setup();
    await db.insert(s.portfolio_snapshots).values({ equity: 50000, cash: 50000, positions_value: 0, positions: [] });
    await sim.placeOrder(buyOrder("T1", 20));
    await seedTrade(db, "T1", "AAPL", "open", 20);
    const r = await reconcile({ broker: sim, db, clock });
    if (r.status !== "fresh") throw new Error("expected fresh");
    expect(r.account.cash).toBe(99000);
    expect(r.account.cash + r.positions.reduce((a, p) => a + p.marketValue, 0)).toBeCloseTo(r.account.equity, 2);
    expect(r.discrepancies).toEqual([]);
  });

  it("T-REC-02 and 03: an unknown position is flagged high, kept in the result and never sold", async () => {
    const { db, clock, sim } = await setup();
    await sim.placeOrder(buyOrder("X1", 10)); // a position the database does not know (placed by hand)
    const place = vi.spyOn(sim, "placeOrder");
    const cancel = vi.spyOn(sim, "cancelOrder");
    const r = await reconcile({ broker: sim, db, clock });
    if (r.status !== "fresh") throw new Error("expected fresh");
    expect(r.positions).toMatchObject([{ symbol: "AAPL", qty: 10 }]);
    expect(r.discrepancies).toEqual([{ kind: "untracked_position", symbol: "AAPL", qty: 10 }]);
    const events = await db.select().from(s.risk_events);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ rule_id: "reconcile_untracked_position", ticker: "AAPL" });
    expect(events[0].severity).toBe("high");
    expect(await count(db, s.trades)).toBe(0); // no trade with a made-up reason
    expect(place).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    await reconcile({ broker: sim, db, clock }); // next 15-minute run: same flag is not repeated
    expect(await count(db, s.risk_events)).toBe(1);
  });

  it("T-REC-05: database says 100, Alpaca says 60: flagged, Alpaca's number is what the snapshot holds", async () => {
    const { db, clock, sim } = await setup();
    await sim.placeOrder(buyOrder("T1", 60));
    await seedTrade(db, "T1", "AAPL", "open", 100);
    const r = await reconcile({ broker: sim, db, clock });
    if (r.status !== "fresh") throw new Error("expected fresh");
    expect(r.discrepancies).toEqual([{ kind: "quantity_mismatch", symbol: "AAPL", tradeId: expect.any(Number), dbQty: 100, alpacaQty: 60 }]);
    expect((await db.select().from(s.risk_events))[0].rule_id).toBe("reconcile_quantity_mismatch");
    const [snap] = await db.select().from(s.portfolio_snapshots);
    expect(snap.positions).toMatchObject([{ symbol: "AAPL", qty: 60 }]);
  });

  it("T-REC-07: an order that filled while the system was down is mirrored with Alpaca's fill", async () => {
    const { db, clock, sim } = await setup();
    await seedTrade(db, "T1", "AAPL", "submitted", 10);
    await db.insert(s.orders).values({ client_order_id: clientOrderId("T1", "B"), side: "buy", qty: 10, type: "market", status: "pending_submit" });
    await sim.placeOrder(buyOrder("T1", 10));
    await reconcile({ broker: sim, db, clock });
    const [o] = await db.select().from(s.orders).where(eq(s.orders.client_order_id, clientOrderId("T1", "B")));
    expect(o).toMatchObject({ status: "filled", filled_qty: 10, filled_avg_price: 50 });
    expect(o.alpaca_order_id).toBeTruthy();
    expect(await count(db, s.orders)).toBe(1);
  });

  it("T-REC-08: an Alpaca order the database lacks is adopted and linked to its trade, once", async () => {
    const { db, clock, sim } = await setup();
    const trade = await seedTrade(db, "T7", "AAPL", "submitted", 10);
    sim.failNext("placeOrder", "timeout_after_accept");
    await sim.placeOrder(buyOrder("T7", 10)).catch(() => undefined);
    await reconcile({ broker: sim, db, clock });
    await reconcile({ broker: sim, db, clock });
    const rows = await db.select().from(s.orders);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ client_order_id: "ANCH-T7-B", trade_id: trade.id, purpose: "entry" });
  });

  it("only ANCH- orders are mirrored", async () => {
    const { db, clock } = await setup();
    const sim = new SimBroker({ clock, prices: { AAPL: 50 } });
    const base = sim.listOrders.bind(sim);
    vi.spyOn(sim, "listOrders").mockImplementation(async (f) => [
      ...(await base(f)),
      { brokerOrderId: "x", clientOrderId: "manual-1", symbol: "AAPL", side: "buy", type: "market", timeInForce: "day", qty: 1, filledQty: 0, filledAvgPrice: null, stopPrice: null, status: "new", submittedAt: clock.now(), filledAt: null },
    ]);
    await reconcile({ broker: sim, db, clock });
    expect(await count(db, s.orders)).toBe(0);
  });
});

describe("reconcile: stale and unsafe data (8.4a)", () => {
  it("T-REC-09 and 12: a failed account read gives stale and writes nothing", async () => {
    const { db, clock, sim } = await setup();
    await sim.placeOrder(buyOrder("X1", 10));
    sim.failNext("getAccount", 503, 1);
    const r = await reconcile({ broker: sim, db, clock });
    expect(r).toMatchObject({ status: "stale", buysAllowed: false, reason: "ALPACA_HTTP_503" });
    expect(await count(db, s.portfolio_snapshots)).toBe(0);
    expect(await count(db, s.orders)).toBe(0);
    expect(await count(db, s.risk_events)).toBe(0);
  });
  it("T-REC-10: data older than two minutes is stale", async () => {
    const { db, clock, sim } = await setup();
    const old = wrap(sim, { getAccount: async () => ({ ...(await sim.getAccount()), fetchedAt: new Date(clock.now().getTime() - 121_000) }) });
    expect(await reconcile({ broker: old, db, clock })).toMatchObject({ status: "stale", reason: "RECONCILE_DATA_TOO_OLD", buysAllowed: false });
    const fresh = wrap(sim, { getAccount: async () => ({ ...(await sim.getAccount()), fetchedAt: new Date(clock.now().getTime() - 119_000) }) });
    expect((await reconcile({ broker: fresh, db, clock })).status).toBe("fresh");
  });
  it("T-REC-11: reconcile never places or cancels an order", async () => {
    const { db, clock, sim } = await setup();
    await sim.placeOrder(buyOrder("X1", 10));
    const place = vi.spyOn(sim, "placeOrder");
    const cancel = vi.spyOn(sim, "cancelOrder");
    await reconcile({ broker: sim, db, clock });
    expect(place).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  });
  it("T-REC-13: ten parallel runs leave one order row and one risk event", async () => {
    const { db, clock, sim } = await setup();
    await seedTrade(db, "T1", "AAPL", "submitted", 10);
    await sim.placeOrder(buyOrder("T1", 10));
    await sim.placeOrder(buyOrder("X2", 5, "MSFT"));
    const results = await Promise.all(Array.from({ length: 10 }, () => reconcile({ broker: sim, db, clock })));
    expect(results.every((r) => r.status === "fresh")).toBe(true);
    expect(await count(db, s.orders)).toBe(2);
    expect(await count(db, s.risk_events)).toBe(1);
  });
  it("T-REC-14: a short or fractional position is flagged, not hidden or rounded", async () => {
    const { db, clock, sim } = await setup();
    const at = clock.now();
    const odd: Position[] = [
      { symbol: "AAPL", side: "short", qty: -5, avgEntryPrice: 50, marketValue: -250, currentPrice: 50, fetchedAt: at },
      { symbol: "MSFT", side: "long", qty: 1.5, avgEntryPrice: 100, marketValue: 150, currentPrice: 100, fetchedAt: at },
    ];
    const broker = wrap(sim, { getPositions: async () => odd });
    const r = await reconcile({ broker, db, clock });
    if (r.status !== "fresh") throw new Error("expected fresh");
    expect(r.positions).toEqual(odd);
    expect(r.discrepancies.filter((d) => d.kind === "short_or_fractional_position")).toHaveLength(2);
    expect((await db.select().from(s.risk_events)).filter((e) => e.rule_id === "reconcile_short_or_fractional")).toHaveLength(2);
  });
  it("T-REC-15: an account that is not active or is blocked allows no new buys", async () => {
    const { db, clock, sim } = await setup();
    sim.setAccountStatus("ACCOUNT_UPDATED");
    expect(await reconcile({ broker: sim, db, clock })).toMatchObject({ status: "fresh", buysAllowed: false });
    sim.setAccountStatus("ACTIVE", true);
    expect(await reconcile({ broker: sim, db, clock })).toMatchObject({ status: "fresh", buysAllowed: false });
  });
});

describe("reconcile settles trades from their orders (ARCHITECTURE 13.3 rules 2 and 4)", () => {
  const statusOf = async (db: Db, code: string) => (await db.select().from(s.trades).where(eq(s.trades.trade_code, code)))[0];
  const moves = async (db: Db) => (await db.select().from(s.state_transitions)).map((r) => `${r.from_state}>${r.to_state}`);

  it("a filled buy moves submitted -> open with entry price and quantity from Alpaca; a second run changes nothing", async () => {
    const { db, clock, sim } = await setup();
    await seedTrade(db, "T1", "AAPL", "submitted", 10);
    await sim.placeOrder(buyOrder("T1", 10));
    await sim.getAccount();
    await reconcile({ broker: sim, db, clock });
    expect(await statusOf(db, "T1")).toMatchObject({ status: "open", entry_qty: 10, entry_price: 50 });
    const before = await moves(db);
    expect(before).toEqual(["submitted>open"]);
    expect((await reconcile({ broker: sim, db, clock })).status).toBe("fresh");
    expect(await moves(db)).toEqual(before);
  });

  it("a partly filled buy stays submitted", async () => {
    const { db, clock, sim } = await setup();
    await seedTrade(db, "T1", "AAPL", "submitted", 10);
    sim.planPartialFill(4);
    await sim.placeOrder(buyOrder("T1", 10));
    await sim.getAccount();
    await reconcile({ broker: sim, db, clock });
    expect((await statusOf(db, "T1")).status).toBe("submitted");
    expect(await moves(db)).toEqual([]);
  });

  it("a buy rejected or cancelled with no fill moves submitted -> rejected / cancelled", async () => {
    const { db, clock, sim } = await setup();
    await seedTrade(db, "T1", "AAPL", "submitted", 10);
    await seedTrade(db, "T2", "MSFT", "submitted", 10);
    const orders = [
      { ...(await sim.placeOrder(buyOrder("T1", 10))), status: "rejected" as const, filledQty: 0, filledAvgPrice: null },
      { ...(await sim.placeOrder(buyOrder("T2", 10, "MSFT"))), status: "canceled" as const, filledQty: 0, filledAvgPrice: null },
    ];
    const b = wrap(sim, { listOrders: async () => orders, getOrderByClientId: async () => null, getPositions: async () => [] });
    await reconcile({ broker: b, db, clock });
    expect((await statusOf(db, "T1")).status).toBe("rejected");
    expect((await statusOf(db, "T2")).status).toBe("cancelled");
  });

  it("a filled sell moves closing -> closed with exit price and pnl; the stored exit reason stays", async () => {
    const { db, clock, sim } = await setup();
    const t = await seedTrade(db, "T1", "AAPL", "closing", 10);
    await db.update(s.trades).set({ entry_price: 48, exit_client_order_id: clientOrderId("T1", "S"), exit_reason_code: "time_limit", exit_reason_text: "day 3" }).where(eq(s.trades.id, t.id));
    await sim.placeOrder(buyOrder("T1", 10));
    await sim.getAccount();
    await sim.placeOrder(gated({ kind: "exit_sell", symbol: "AAPL", qty: 10, type: "market", timeInForce: "day", clientOrderId: clientOrderId("T1", "S") }));
    await sim.getAccount();
    await reconcile({ broker: sim, db, clock });
    expect(await statusOf(db, "T1")).toMatchObject({ status: "closed", exit_price: 50, exit_qty: 10, pnl_usd: 20, exit_reason_code: "time_limit" });
    expect(await moves(db)).toEqual(["closing>closed"]);
  });
});
