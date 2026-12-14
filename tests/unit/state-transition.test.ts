// Step 3b: state machines and job claim, on in-memory Postgres (real migrations).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { freshDb } from "./_db-test-utils";
import * as schema from "@/lib/db/schema";
import { TRANSITIONS } from "@/lib/state/tables";
import { createWithState, transition } from "@/lib/state/transition";
import { claimJobRun, failTimedOutRuns, finishJobRun } from "@/lib/state/jobs";
import { closeTradeFromFilledStop } from "@/lib/state/trades";
import { ConcurrentUpdateError, InvalidTransitionError } from "@/lib/safety/errors";
import type { DbOrTx } from "@/lib/state/types";

const at = new Date("2026-12-14T15:00:00Z");
let db: any; // eslint-disable-line @typescript-eslint/no-explicit-any
beforeEach(async () => { db = (await freshDb()).db; vi.spyOn(console, "warn").mockImplementation(() => {}); });

const audit = async () => (await db.select().from(schema.state_transitions)) as { from_state: string | null; to_state: string; machine: string }[];
const newTrade = (code = "T1", ticker = "AAPL", extra = {}) =>
  createWithState(db as DbOrTx, "trade", { trade_code: code, ticker, ...extra } as never, "planned", "approved", at);
const newConf = (extra = {}) =>
  createWithState(db as DbOrTx, "confirmation", { ref_code: `R${Math.random()}`, kind: "rule_change", tier: 2, ...extra } as never, "pending", "asked", at);

async function makeEvent(ticker: string) {
  const [src] = await db.insert(schema.sources).values({ name: `s${ticker}`, domain: `${ticker}.test`, tier: 1, base_trust: 0.5, current_trust: 0.5 } as never).returning();
  const [ni] = await db.insert(schema.news_items).values({ source_id: src.id, url: "https://x.test/a", title: "t" } as never).returning();
  const [e] = await db.insert(schema.events).values({ news_item_id: ni.id, ticker, event_type: "x", direction: "bullish", materiality: 3,
    surprise: 3, confirmed: true, novelty: "new", priced_in: "low", summary: "s", prompt_version: "v", model: "m" }).returning();
  return e as { id: number };
}

// Walk a trade to the given state through legal moves; `submitted -> open` needs the H2/H6 columns.
async function tradeIn(state: string, code: string) {
  const ev = await makeEvent(code);
  const id = await newTrade(code, code, { primary_event_id: ev.id, entry_reason: "r" });
  const path: Record<string, string[]> = {
    planned: [], submitted: ["submitted"], open: ["submitted", "open"], closing: ["submitted", "open", "closing"],
    closed: ["submitted", "open", "closed"], rejected: ["rejected"], cancelled: ["cancelled"],
  };
  let from = "planned";
  for (const to of path[state]) {
    await transition(db, "trade", id, to as never, { from: from as never, reason: "t", at });
    from = to;
  }
  return id;
}

describe("transition tables", () => {
  it("has the exact edge counts from 5.1 to 5.3", () => {
    expect(TRANSITIONS.trade).toHaveLength(9);
    expect(TRANSITIONS.confirmation).toHaveLength(5);
    expect(TRANSITIONS.job).toHaveLength(3);
  });
  it("every illegal trade pair is refused and no row or audit changes", async () => {
    const states = schema.TRADE_STATUSES;
    const legal = new Set(TRANSITIONS.trade.map((e) => `${e.from}>${e.to}`));
    const id = await newTrade();
    for (const from of states) for (const to of states) {
      if (legal.has(`${from}>${to}`)) continue;
      await expect(transition(db, "trade", id, to, { from, reason: "x", at })).rejects.toBeInstanceOf(InvalidTransitionError);
    }
    expect(await audit()).toHaveLength(1); // only the creation row
  });
  it("every legal trade edge works from its source state", async () => {
    let n = 0;
    for (const e of TRANSITIONS.trade) {
      const id = await tradeIn(e.from, `E${n++}`);
      const before = (await audit()).length;
      const row = await transition(db, "trade", id, e.to, { from: e.from, reason: "ok", at });
      expect(row.status).toBe(e.to);
      expect((await audit()).length).toBe(before + 1);
    }
  });
  it("terminal states have no way out", () => {
    for (const s of ["closed", "rejected", "cancelled"]) expect(TRANSITIONS.trade.some((e) => e.from === s)).toBe(false);
    for (const s of ["accepted", "declined", "superseded", "expired"]) expect(TRANSITIONS.confirmation.some((e) => e.from === s)).toBe(false);
    for (const s of ["succeeded", "failed", "skipped"]) expect(TRANSITIONS.job.some((e) => e.from === s)).toBe(false);
  });
});

describe("transition behaviour", () => {
  it("writes the audit row with from, to, reason", async () => {
    const id = await newTrade();
    await transition(db, "trade", id, "cancelled", { from: "planned", reason: "price moved", at });
    const a = await audit();
    expect(a.map((r) => [r.from_state, r.to_state])).toEqual([[null, "planned"], ["planned", "cancelled"]]);
  });
  it("is idempotent for a repeated move and refuses a wrong 'from'", async () => {
    const id = await newTrade();
    await transition(db, "trade", id, "cancelled", { from: "planned", reason: "a", at });
    await transition(db, "trade", id, "cancelled", { from: "planned", reason: "a", at }); // repeat: no throw
    expect(await audit()).toHaveLength(2);
    await expect(transition(db, "trade", id, "rejected", { from: "planned", reason: "b", at })).rejects.toBeInstanceOf(ConcurrentUpdateError);
  });
  it("rolls everything back if the audit insert fails", async () => {
    const id = await newTrade();
    // A reason is fine; break the audit insert with a too-late CHECK: a bad machine name is not possible, so drop the table's column default via a trigger.
    await db.execute(sql`CREATE FUNCTION boom() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'audit down'; END $$ LANGUAGE plpgsql`);
    await db.execute(sql`CREATE TRIGGER boom_t BEFORE INSERT ON state_transitions FOR EACH ROW WHEN (NEW.to_state = 'cancelled') EXECUTE FUNCTION boom()`);
    await expect(transition(db, "trade", id, "cancelled", { from: "planned", reason: "x", at })).rejects.toThrow();
    const [t] = await db.select().from(schema.trades);
    expect(t.status).toBe("planned");
  });
  it("closes a trade from a filled stop with reason, price, qty and pnl", async () => {
    const id = await tradeIn("open", "STP");
    const row = await closeTradeFromFilledStop(db, id, { price: 90, qty: 10, at, entryPrice: 100 });
    expect(row).toMatchObject({ status: "closed", exit_reason_code: "stop_loss", exit_price: 90, exit_qty: 10, pnl_usd: -100 });
    expect(row.pnl_pct).toBeCloseTo(-10);
  });
  it("confirmation pending -> pending obeys the reminder and round guards", async () => {
    const id = await newConf({ reminder_count: 7 });
    await transition(db, "confirmation", id, "pending", { from: "pending", reason: "reminder", at, patch: { reminder_count: 8 } });
    await expect(transition(db, "confirmation", id, "pending", { from: "pending", reason: "again", at })).rejects.toBeInstanceOf(InvalidTransitionError);
    const id2 = await newConf({ rounds: 5 });
    await expect(transition(db, "confirmation", id2, "pending", { from: "pending", reason: "q", at })).rejects.toBeInstanceOf(InvalidTransitionError);
    await transition(db, "confirmation", id2, "declined", { from: "pending", reason: "5 rounds", at });
  });
  it("refuses a non-initial creation state", async () => {
    await expect(createWithState(db, "trade", { trade_code: "Z", ticker: "Z" } as never, "open", "x", at)).rejects.toBeInstanceOf(InvalidTransitionError);
  });
});

describe("job runs", () => {
  it("a duplicate claim returns claimed:false and adds no audit row", async () => {
    const k = { jobName: "monitor", tradingDate: "2026-12-14", at };
    const a = await claimJobRun(db, k);
    const b = await claimJobRun(db, k);
    expect(a.claimed).toBe(true);
    expect(b).toEqual({ claimed: false });
    expect(await audit()).toHaveLength(1);
    expect((await claimJobRun(db, { ...k, slot: "catchup-1" })).claimed).toBe(true);
  });
  it("finishes a run once and fails stale started runs as timed_out", async () => {
    const a = await claimJobRun(db, { jobName: "decide", tradingDate: "2026-12-14", at });
    if (!a.claimed) throw new Error("x");
    await finishJobRun(db, a.runId, "succeeded", { reason: "done", at });
    await expect(finishJobRun(db, a.runId, "failed", { reason: "late", at })).rejects.toBeInstanceOf(ConcurrentUpdateError);
    const b = await claimJobRun(db, { jobName: "execute", tradingDate: "2026-12-14", at });
    if (!b.claimed) throw new Error("x");
    expect(await failTimedOutRuns(db, new Date(at.getTime() + 5 * 60_000))).toEqual([]);
    expect(await failTimedOutRuns(db, new Date(at.getTime() + 7 * 60_000))).toEqual([b.runId]);
    const [r] = await db.select().from(schema.job_runs).where(sql`id = ${b.runId}`);
    expect(r).toMatchObject({ status: "failed", error: "timed_out" });
  });
});

describe("schema additions", () => {
  it("risk_events.severity accepts low/medium/high only; orders.send_attempts defaults to 0", async () => {
    await db.insert(schema.risk_events).values({ rule_id: "x", severity: "high" });
    await expect(db.insert(schema.risk_events).values({ rule_id: "x", severity: "normal" })).rejects.toThrow();
    const cols = await db.execute(sql`select column_default from information_schema.columns where table_name='orders' and column_name='send_attempts'`);
    expect(JSON.stringify(cols)).toContain("0");
  });
});
