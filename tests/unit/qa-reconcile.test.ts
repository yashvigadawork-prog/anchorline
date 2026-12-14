// QA (independent). T-REC-*: Alpaca is the source of truth; stale data means no new buys; an unknown position is
// flagged high and never sold. Uses SimBroker and an in-memory Postgres with the real migrations.
import { eq } from "drizzle-orm";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { reconcile } from "@/lib/broker/reconcile";
import { SimBroker } from "@/lib/broker/sim";
import { clientOrderId } from "@/lib/broker/order-ids";
import type { BrokerAdapter, GatedOrder, OrderRequest } from "@/lib/broker/types";
import * as s from "@/lib/db/schema";
import { createFakeClock } from "@/lib/market/clock";
import { freshDb } from "./_db-test-utils";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 }); // in-memory Postgres start-up is slow when the machine is busy
const clients: PGlite[] = [];
afterAll(() => Promise.all(clients.map((c) => c.close())));

async function setup(at = "2026-12-14T15:00:00Z", prices: Record<string, number> = { AAPL: 50, MSFT: 100, NVDA: 33.33 }) {
  const { db, client } = await freshDb();
  clients.push(client);
  const clock = createFakeClock(new Date(at));
  const sim = new SimBroker({ clock, prices });
  return { db, clock, sim };
}
type Db = Awaited<ReturnType<typeof setup>>["db"];
const wrap = (b: BrokerAdapter, o: Partial<BrokerAdapter>): BrokerAdapter =>
  new Proxy(b, { get: (t, p) => (p in o ? (o as Record<string | symbol, unknown>)[p] : typeof (t as never)[p] === "function" ? ((t as never)[p] as () => unknown).bind(t) : (t as never)[p]) });
const gated = (o: OrderRequest) => o as GatedOrder;
const buy = (code: string, qty: number, symbol = "AAPL") => gated({ kind: "entry_buy", symbol, qty, type: "market", timeInForce: "day", clientOrderId: clientOrderId(code, "B") });
const stop = (code: string, qty: number, price: number, symbol = "AAPL") => gated({ kind: "protective_stop", symbol, qty, type: "stop", stopPrice: price, timeInForce: "gtc", clientOrderId: clientOrderId(code, "STP") });

async function seedTrade(db: Db, code: string, ticker: string, status: "open" | "submitted", qty: number) {
  const [src] = await db.insert(s.sources).values({ name: "t", domain: `${code}.example`, tier: 1, base_trust: 0.5, current_trust: 0.5 }).returning();
  const [news] = await db.insert(s.news_items).values({ source_id: src.id, url: `https://${code}.example/a`, title: "t" }).returning();
  const [ev] = await db.insert(s.events).values({ news_item_id: news.id, ticker, event_type: "earnings", direction: "bullish", materiality: 4, surprise: 3, confirmed: true, novelty: "new", priced_in: "low", summary: "s", prompt_version: "v1", model: "m" }).returning();
  const [t] = await db.insert(s.trades).values({ trade_code: code, ticker, status, primary_event_id: ev.id, entry_reason: "because", entry_qty: qty, entry_client_order_id: clientOrderId(code, "B") }).returning();
  return t;
}
const n = async (db: Db, t: typeof s.orders | typeof s.risk_events | typeof s.portfolio_snapshots | typeof s.trades) => (await db.select().from(t)).length;

describe("[T-REC-10] fresh vs stale on the 2-minute line (spec 8.4a)", () => {
  const aged = (sim: SimBroker, clock: ReturnType<typeof createFakeClock>, ms: number) =>
    wrap(sim, { getAccount: async () => ({ ...(await sim.getAccount()), fetchedAt: new Date(clock.now().getTime() - ms) }) });
  it("119.999 s and exactly 120 s old are fresh; 120.001 s is stale", async () => {
    const { db, clock, sim } = await setup();
    expect((await reconcile({ broker: aged(sim, clock, 119_999), db, clock })).status).toBe("fresh");
    expect((await reconcile({ broker: aged(sim, clock, 120_000), db, clock })).status).toBe("fresh");
    const r = await reconcile({ broker: aged(sim, clock, 120_001), db, clock });
    expect(r).toMatchObject({ status: "stale", buysAllowed: false, reason: "RECONCILE_DATA_TOO_OLD", discrepancies: [] });
  });
  it("an old POSITIONS read makes the whole result stale, even if the account is fresh", async () => {
    const { db, clock, sim } = await setup();
    await sim.placeOrder(buy("T1", 5));
    const old = wrap(sim, { getPositions: async () => (await sim.getPositions()).map((p) => ({ ...p, fetchedAt: new Date(clock.now().getTime() - 300_000) })) });
    expect(await reconcile({ broker: old, db, clock })).toMatchObject({ status: "stale", buysAllowed: false });
  });
  it("stale writes nothing: no snapshot, no order row, no risk event", async () => {
    const { db, clock, sim } = await setup();
    await sim.placeOrder(buy("X1", 10));
    await reconcile({ broker: aged(sim, clock, 500_000), db, clock });
    expect([await n(db, s.portfolio_snapshots), await n(db, s.orders), await n(db, s.risk_events)]).toEqual([0, 0, 0]);
  });
  it("a fresh result says buysAllowed true (positive control)", async () => {
    const { db, clock, sim } = await setup();
    expect(await reconcile({ broker: sim, db, clock })).toMatchObject({ status: "fresh", buysAllowed: true });
  });
});

describe("[T-REC-09, T-REC-12] any failed read means stale, no new buys, and no half-written state", () => {
  for (const method of ["getAccount", "getPositions", "listOrders"] as const) {
    for (const status of [500, 503, 429, 403, "timeout"] as const) {
      it(`${method} fails with ${status}: stale, buysAllowed false, database untouched`, async () => {
        const { db, clock, sim } = await setup();
        await sim.placeOrder(buy("X1", 10));
        sim.failNext(method, status as never, 1);
        const r = await reconcile({ broker: sim, db, clock });
        expect(r).toMatchObject({ status: "stale", buysAllowed: false });
        expect(typeof (r as { reason: string }).reason).toBe("string");
        expect([await n(db, s.portfolio_snapshots), await n(db, s.orders), await n(db, s.risk_events), await n(db, s.trades)]).toEqual([0, 0, 0, 0]);
      });
    }
  }
  it("the stale reason is a code, never the error message (no text from the outside service)", async () => {
    const { db, clock, sim } = await setup();
    const broker = wrap(sim, { getAccount: async () => { throw new Error("CANARY-secret-key leaked in message"); } });
    const r = await reconcile({ broker, db, clock });
    expect(r).toMatchObject({ status: "stale" });
    expect(JSON.stringify(r)).not.toContain("CANARY");
  });
  it("a database failure inside the transaction leaves nothing half-written", async () => {
    const { db, clock, sim } = await setup();
    await sim.placeOrder(buy("X1", 10));
    // An order row that cannot be inserted (qty must be > 0 is impossible here); force the failure with a broken broker order.
    const broken = wrap(sim, { listOrders: async (f) => [...(await sim.listOrders(f)), { ...(await sim.listOrders(f))[0], clientOrderId: "ANCH-T9-B", brokerOrderId: "dup", side: "buy", type: "limit" as never, status: "new", qty: 5, filledQty: 0 }] });
    const before = [await n(db, s.portfolio_snapshots), await n(db, s.orders), await n(db, s.risk_events)];
    await reconcile({ broker: broken, db, clock }).catch(() => undefined);
    const after = [await n(db, s.portfolio_snapshots), await n(db, s.orders), await n(db, s.risk_events)];
    // Either the whole run committed (all three advanced together) or none did.
    const committed = after[0] === 1;
    expect(after).toEqual(committed ? [1, 2, 1] : before);
  });
});

describe("[T-REC-02, T-REC-03, K2, H2] an unknown position is flagged high and NEVER sold", () => {
  it("flags it high, counts it in the snapshot and the returned positions, sells nothing, cancels nothing, makes no trade", async () => {
    const { db, clock, sim } = await setup();
    await sim.placeOrder(buy("X1", 10)); // placed by hand: the database does not know it
    await sim.getAccount();
    const place = vi.spyOn(sim, "placeOrder");
    const cancel = vi.spyOn(sim, "cancelOrder");
    const ordersBefore = await sim.listOrders({ status: "all" });
    const r = await reconcile({ broker: sim, db, clock });
    if (r.status !== "fresh") throw new Error("expected fresh");
    expect(r.discrepancies).toEqual([{ kind: "untracked_position", symbol: "AAPL", qty: 10 }]);
    expect(r.positions).toMatchObject([{ symbol: "AAPL", qty: 10 }]);
    const [ev] = await db.select().from(s.risk_events);
    expect(ev.severity).toBe("high");
    expect(ev.ticker).toBe("AAPL");
    expect(place).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    expect(await sim.listOrders({ status: "all" })).toEqual(ordersBefore); // Alpaca still holds exactly what it held
    expect((await sim.getPositions())[0].qty).toBe(10); // still held
    expect(await n(db, s.trades)).toBe(0);
    const [snap] = await db.select().from(s.portfolio_snapshots);
    expect(snap.positions_value).toBe(500); // the unknown position is inside the exposure that an auditor reads
    expect(snap.equity).toBe(100_000);
  });
  it("a position that the database tracks is NOT flagged (positive control)", async () => {
    const { db, clock, sim } = await setup();
    await sim.placeOrder(buy("T1", 10));
    await seedTrade(db, "T1", "AAPL", "open", 10);
    const r = await reconcile({ broker: sim, db, clock });
    if (r.status !== "fresh") throw new Error("expected fresh");
    expect(r.discrepancies).toEqual([]);
    expect(await n(db, s.risk_events)).toBe(0);
  });
  it("a closed trade does not hide a position still held at Alpaca: it is flagged as unknown", async () => {
    const { db, clock, sim } = await setup();
    await sim.placeOrder(buy("T1", 10));
    const t = await seedTrade(db, "T1", "AAPL", "open", 10);
    await db.update(s.trades).set({ status: "closed", exit_reason_code: "time_limit", exit_reason_text: "x" }).where(eq(s.trades.id, t.id));
    const r = await reconcile({ broker: sim, db, clock });
    if (r.status !== "fresh") throw new Error("expected fresh");
    expect(r.discrepancies.map((d) => d.kind)).toEqual(["untracked_position"]);
  });
  it("the high flag is raised again the next day if the position is still there, not at every 15-minute run", async () => {
    const { db, clock, sim } = await setup();
    await sim.placeOrder(buy("X1", 10));
    await reconcile({ broker: sim, db, clock });
    clock.advance(15 * 60_000);
    await reconcile({ broker: sim, db, clock });
    expect(await n(db, s.risk_events)).toBe(1);
    clock.advance(25 * 3_600_000);
    await reconcile({ broker: sim, db, clock });
    expect(await n(db, s.risk_events)).toBe(2);
  });
});

describe("[T-REC-06, T-REC-16, K5] the cash is Alpaca's cash, taken this run", () => {
  it("a database snapshot saying 50,000 never reaches the result; the new snapshot holds Alpaca's numbers to the cent", async () => {
    const { db, clock, sim } = await setup();
    await db.insert(s.portfolio_snapshots).values({ equity: 50_000, cash: 50_000, positions_value: 0, positions: [] });
    await sim.placeOrder(buy("T1", 3, "NVDA"));
    await sim.placeOrder(buy("T2", 7, "MSFT"));
    await sim.getAccount();
    await seedTrade(db, "T1", "NVDA", "open", 3);
    await seedTrade(db, "T2", "MSFT", "open", 7);
    const r = await reconcile({ broker: sim, db, clock });
    if (r.status !== "fresh") throw new Error("expected fresh");
    expect(r.account.cash).toBeCloseTo(100_000 - 3 * 33.33 - 700, 2);
    const snaps = await db.select().from(s.portfolio_snapshots);
    const fresh = snaps.at(-1)!;
    expect(fresh.cash).toBeCloseTo(r.account.cash, 2);
    expect(Math.round((fresh.cash + fresh.positions_value) * 100)).toBe(Math.round(fresh.equity * 100));
  });
  it("cash is negative when Alpaca says so (margin): reconcile reports it, it does not hide or clamp it", async () => {
    const { db, clock } = await setup();
    const sim = new SimBroker({ clock, prices: { AAPL: 100 }, startingCash: 10_000 });
    await sim.placeOrder(buy("T1", 150));
    await sim.getAccount();
    const r = await reconcile({ broker: sim, db, clock });
    if (r.status !== "fresh") throw new Error("expected fresh");
    expect(r.account.cash).toBe(-5000);
    const snap = (await db.select().from(s.portfolio_snapshots)).at(-1)!;
    expect(snap.cash).toBe(-5000);
  });
  it("no code outside SimBroker reads buying power", () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") ? [p] : []; });
    const bad = walk(join(process.cwd(), "src")).filter((p) => !p.endsWith("broker/sim.ts")).flatMap((p) =>
      readFileSync(p, "utf8").split("\n").flatMap((l, i) => (/buying_?power/i.test(l) && !/^\s*(\/\/|\/\*|\*)/.test(l) ? [`${relative(process.cwd(), p)}:${i + 1}`] : [])));
    expect(bad).toEqual([]);
  });
});

describe("[T-REC-08, T-REC-13, K12] an order Alpaca has and the database lacks is adopted once", () => {
  it("lost reply, then two reconcile runs: one order row, linked to its trade", async () => {
    const { db, clock, sim } = await setup();
    const t = await seedTrade(db, "T7", "AAPL", "submitted", 10);
    sim.failNext("placeOrder", "timeout_after_accept");
    await sim.placeOrder(buy("T7", 10)).catch(() => undefined);
    await reconcile({ broker: sim, db, clock });
    await reconcile({ broker: sim, db, clock });
    const rows = await db.select().from(s.orders);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ client_order_id: "ANCH-T7-B", trade_id: t.id, purpose: "entry", filled_qty: 10 });
  });
  it("twenty parallel runs: one order row, one snapshot per run, one risk event", async () => {
    const { db, clock, sim } = await setup();
    await sim.placeOrder(buy("X5", 5, "MSFT"));
    await sim.placeOrder(buy("T1", 10));
    await seedTrade(db, "T1", "AAPL", "open", 10);
    await Promise.all(Array.from({ length: 20 }, () => reconcile({ broker: sim, db, clock })));
    expect([await n(db, s.orders), await n(db, s.risk_events), await n(db, s.portfolio_snapshots)]).toEqual([2, 1, 20]);
  });
  it("an order that is not ours (no ANCH- ID) is never adopted", async () => {
    const { db, clock, sim } = await setup();
    const base = sim.listOrders.bind(sim);
    vi.spyOn(sim, "listOrders").mockImplementation(async (f) => [...(await base(f)), { brokerOrderId: "m", clientOrderId: "manual-1", symbol: "AAPL", side: "buy", type: "market", timeInForce: "day", qty: 1, filledQty: 0, filledAvgPrice: null, stopPrice: null, status: "new", submittedAt: clock.now(), filledAt: null }]);
    await reconcile({ broker: sim, db, clock });
    expect(await n(db, s.orders)).toBe(0);
  });
});

describe("[T-REC-14, T-REC-15, D4]", () => {
  it("a short, a negative quantity and a fractional quantity are each flagged high, kept in the result and counted", async () => {
    const { db, clock, sim } = await setup();
    const at = clock.now();
    const odd = [
      { symbol: "AAPL", side: "short" as const, qty: -5, avgEntryPrice: 50, marketValue: -250, currentPrice: 50, fetchedAt: at },
      { symbol: "MSFT", side: "long" as const, qty: 1.5, avgEntryPrice: 100, marketValue: 150, currentPrice: 100, fetchedAt: at },
      { symbol: "NVDA", side: "long" as const, qty: -2, avgEntryPrice: 33, marketValue: -66, currentPrice: 33, fetchedAt: at },
    ];
    const r = await reconcile({ broker: wrap(sim, { getPositions: async () => odd }), db, clock });
    if (r.status !== "fresh") throw new Error("expected fresh");
    expect(r.positions).toEqual(odd);
    const ev = await db.select().from(s.risk_events);
    expect(ev.filter((e) => e.rule_id === "reconcile_short_or_fractional").map((e) => e.ticker).sort()).toEqual(["AAPL", "MSFT", "NVDA"]);
    for (const e of ev) expect(e.severity).toBe("high");
  });
  it("account not ACTIVE, trading blocked, or account blocked: fresh data, but no new buys", async () => {
    const { db, clock, sim } = await setup();
    for (const [status, blocked] of [["ACCOUNT_UPDATED", false], ["ACTIVE", true], ["SUBMISSION_FAILED", false], ["", false]] as const) {
      sim.setAccountStatus(status, blocked);
      expect(await reconcile({ broker: sim, db, clock }), `${status} ${blocked}`).toMatchObject({ status: "fresh", buysAllowed: false });
    }
    sim.setAccountStatus("ACTIVE", false);
    expect(await reconcile({ broker: sim, db, clock })).toMatchObject({ buysAllowed: true });
  });
});

describe("[T-REC-11] reconcile is read-only toward the broker", () => {
  it("no method other than the reads is called", async () => {
    const { db, clock, sim } = await setup();
    await sim.placeOrder(buy("X1", 10));
    const spies = (["placeOrder", "cancelOrder"] as const).map((m) => vi.spyOn(sim, m));
    await reconcile({ broker: sim, db, clock });
    for (const sp of spies) expect(sp).not.toHaveBeenCalled();
  });
});

// ---- Tests that describe what the spec and the acceptance criteria require. If they fail, that is a bug report. ----
describe("[T-REC-04, AC 2.6, High HR] a stop that filled while the system was off closes the trade", () => {
  it("open trade, Alpaca has no position and a filled stop sell: trade is closed with reason stop_loss", async () => {
    const { db, clock, sim } = await setup();
    const trade = await seedTrade(db, "T1", "AAPL", "open", 10);
    await sim.placeOrder(buy("T1", 10));
    await sim.getAccount();
    await sim.placeOrder(stop("T1", 10, 48));
    sim.setPrice("AAPL", 47); // stop fills
    await sim.getAccount();
    expect(await sim.getPositions()).toEqual([]);
    await reconcile({ broker: sim, db, clock });
    const [t] = await db.select().from(s.trades).where(eq(s.trades.id, trade.id));
    expect(t.status).toBe("closed");
    expect(t.exit_reason_code).toBe("stop_loss");
  });
  it("at minimum the gap is not silent: an open trade with no position at Alpaca raises a high-severity risk event", async () => {
    const { db, clock, sim } = await setup();
    await seedTrade(db, "T1", "AAPL", "open", 10); // Alpaca holds nothing
    await reconcile({ broker: sim, db, clock });
    const ev = await db.select().from(s.risk_events);
    expect(ev.some((e) => e.ticker === "AAPL" && e.severity === "high")).toBe(true);
  });
});

describe("[T-REC-05, High] database 100 shares, Alpaca 60: the database is brought to Alpaca's number", () => {
  it("the trade's quantity becomes 60 (flag alone is not enough: the case says the database is set to 60)", async () => {
    const { db, clock, sim } = await setup();
    await sim.placeOrder(buy("T1", 60));
    const t = await seedTrade(db, "T1", "AAPL", "open", 100);
    await reconcile({ broker: sim, db, clock });
    const [row] = await db.select().from(s.trades).where(eq(s.trades.id, t.id));
    expect(row.entry_qty).toBe(60);
  });
});

describe("[T-REC-07, High] an old stop that fills after a long weekend is still mirrored", () => {
  it("stop placed Wed 23 Dec, filled Mon 28 Dec (5 calendar days): the order row shows filled", async () => {
    const { db, clock, sim } = await setup("2026-12-23T15:00:00Z");
    await seedTrade(db, "T1", "AAPL", "open", 10);
    await sim.placeOrder(buy("T1", 10));
    await sim.getAccount();
    await sim.placeOrder(stop("T1", 10, 48));
    await db.insert(s.orders).values({ client_order_id: clientOrderId("T1", "STP"), side: "sell", qty: 10, type: "stop", status: "new", purpose: "stop" });
    clock.set(new Date("2026-12-28T15:00:00Z"));
    sim.setPrice("AAPL", 47);
    await sim.getAccount();
    await reconcile({ broker: sim, db, clock });
    const [o] = await db.select().from(s.orders).where(eq(s.orders.client_order_id, clientOrderId("T1", "STP")));
    expect(o.status).toBe("filled");
  });
});

// ---- Added after the Step 1-2 code review (13 Dec): the quantity correction must touch whole, long, tracked positions only. ----
describe("[T-REC-05b, High] the trade quantity is set from Alpaca only for whole, long, tracked positions", () => {
  const pos = (symbol: string, qty: number, side: "long" | "short", at: Date) => ({ symbol, side, qty, avgEntryPrice: 50, marketValue: 50 * qty, currentPrice: 50, fetchedAt: at });
  const qtyOf = async (db: Db, id: number) => (await db.select().from(s.trades).where(eq(s.trades.id, id)))[0].entry_qty;
  it("Alpaca holds more than the database says: the database goes UP to Alpaca's number (both directions)", async () => {
    const { db, clock, sim } = await setup();
    await sim.placeOrder(buy("T1", 100));
    const t = await seedTrade(db, "T1", "AAPL", "open", 60);
    const r = await reconcile({ broker: sim, db, clock });
    expect(await qtyOf(db, t.id)).toBe(100);
    if (r.status !== "fresh") throw new Error("expected fresh");
    expect(r.discrepancies).toMatchObject([{ kind: "quantity_mismatch", dbQty: 60, alpacaQty: 100 }]);
  });
  it("fractional Alpaca quantity: flagged, the database quantity is NOT changed", async () => {
    const { db, clock, sim } = await setup();
    const t = await seedTrade(db, "T1", "AAPL", "open", 10);
    await reconcile({ broker: wrap(sim, { getPositions: async () => [pos("AAPL", 7.5, "long", clock.now())] }), db, clock });
    expect(await qtyOf(db, t.id)).toBe(10);
    expect((await db.select().from(s.risk_events)).some((e) => e.rule_id === "reconcile_short_or_fractional")).toBe(true);
  });
  it("short or negative Alpaca quantity: flagged, the database quantity is NOT changed", async () => {
    const { db, clock, sim } = await setup();
    const t = await seedTrade(db, "T1", "AAPL", "open", 10);
    for (const p of [pos("AAPL", -10, "short", clock.now()), pos("AAPL", -3, "long", clock.now())]) {
      await reconcile({ broker: wrap(sim, { getPositions: async () => [p] }), db, clock });
      expect(await qtyOf(db, t.id), `${p.qty} ${p.side}`).toBe(10);
    }
    expect((await db.select().from(s.risk_events)).some((e) => e.rule_id === "reconcile_short_or_fractional")).toBe(true);
  });
  // BUG QA-B1 (Low): the code flags side "short" but still writes a positive qty into the trade. Alpaca reports shorts with a
  // negative qty, so this input is not expected from the real service; it is a defensive gap. Real test, expected to fail until fixed.
  it("[QA-B1] a position marked side=short with a positive qty is flagged and the database quantity is NOT changed", async () => {
    const { db, clock, sim } = await setup();
    const t = await seedTrade(db, "T1", "AAPL", "open", 10);
    await reconcile({ broker: wrap(sim, { getPositions: async () => [pos("AAPL", 3, "short", clock.now())] }), db, clock });
    expect(await qtyOf(db, t.id)).toBe(10);
  });
  it("a trade still 'submitted' (buy part filled) keeps its quantity: the buy may still be filling", async () => {
    const { db, clock, sim } = await setup();
    const t = await seedTrade(db, "T1", "AAPL", "submitted", 10);
    await reconcile({ broker: wrap(sim, { getPositions: async () => [pos("AAPL", 4, "long", clock.now())] }), db, clock });
    expect(await qtyOf(db, t.id)).toBe(10);
  });
  it("an exit in progress (a sell has filled some shares) is not 'corrected' back up or down", async () => {
    const { db, clock, sim } = await setup();
    await sim.placeOrder(buy("T1", 10));
    const t = await seedTrade(db, "T1", "AAPL", "open", 10);
    await sim.placeOrder(gated({ kind: "exit_sell", symbol: "AAPL", qty: 4, type: "market", timeInForce: "day", clientOrderId: clientOrderId("T1", "S") }));
    await reconcile({ broker: sim, db, clock });
    expect(await qtyOf(db, t.id)).toBe(10);
  });
  it("an untracked position creates no trade and a closed trade is not edited", async () => {
    const { db, clock, sim } = await setup();
    await sim.placeOrder(buy("T1", 5));
    const t = await seedTrade(db, "T1", "AAPL", "open", 10);
    await db.update(s.trades).set({ status: "closed", exit_reason_code: "time_limit", exit_reason_text: "x" }).where(eq(s.trades.id, t.id));
    await reconcile({ broker: sim, db, clock });
    expect(await qtyOf(db, t.id)).toBe(10);
    expect(await n(db, s.trades)).toBe(1);
  });
  it("running twice gives the same quantity and one flag (safe to repeat)", async () => {
    const { db, clock, sim } = await setup();
    await sim.placeOrder(buy("T1", 60));
    const t = await seedTrade(db, "T1", "AAPL", "open", 100);
    await reconcile({ broker: sim, db, clock });
    await reconcile({ broker: sim, db, clock });
    expect(await qtyOf(db, t.id)).toBe(60);
    expect((await db.select().from(s.risk_events)).filter((e) => e.rule_id === "reconcile_quantity_mismatch")).toHaveLength(1);
  });
});

describe("[T-REC-07b, High] unfinished orders are looked up by client ID", () => {
  it("a failed lookup of an unfinished order makes the run stale, nothing written", async () => {
    const { db, clock, sim } = await setup();
    await seedTrade(db, "T1", "AAPL", "open", 10);
    await db.insert(s.orders).values({ client_order_id: clientOrderId("T1", "STP"), side: "sell", qty: 10, type: "stop", status: "new", purpose: "stop" });
    const broker = wrap(sim, { getOrderByClientId: async () => { throw new Error("boom"); } });
    expect(await reconcile({ broker, db, clock })).toMatchObject({ status: "stale", buysAllowed: false });
    expect(await n(db, s.portfolio_snapshots)).toBe(0);
  });
  it("an unfinished database order that Alpaca does not know does not crash the run and is not invented", async () => {
    const { db, clock, sim } = await setup();
    await db.insert(s.orders).values({ client_order_id: "ANCH-T9-STP", side: "sell", qty: 10, type: "stop", status: "new", purpose: "stop" });
    expect(await reconcile({ broker: sim, db, clock })).toMatchObject({ status: "fresh" });
    expect((await db.select().from(s.orders))[0]).toMatchObject({ client_order_id: "ANCH-T9-STP", status: "new" });
  });
  it("orders already final in the database cause no per-order lookup (no needless calls)", async () => {
    const { db, clock, sim } = await setup();
    await db.insert(s.orders).values({ client_order_id: "ANCH-T9-B", side: "buy", qty: 1, type: "market", status: "filled", purpose: "entry" });
    const spy = vi.spyOn(sim, "getOrderByClientId");
    await reconcile({ broker: sim, db, clock });
    expect(spy).not.toHaveBeenCalled();
  });
});
