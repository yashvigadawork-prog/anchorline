// QA Step 3 (state). Independent of the builder's test: full transition matrix against the spec tables 5.1 to 5.3
// (written here from the spec, not imported), concurrency, rollback, idempotency, job claims, stale runs.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import type { PGlite } from "@electric-sql/pglite";
import { freshDb } from "./_db-test-utils";
import * as schema from "@/lib/db/schema";
import { createWithState, transition } from "@/lib/state/transition";
import { claimJobRun, failTimedOutRuns, finishJobRun } from "@/lib/state/jobs";
import { closeTradeFromFilledStop } from "@/lib/state/trades";
import { ConcurrentUpdateError, InvalidTransitionError } from "@/lib/safety/errors";

/* eslint-disable @typescript-eslint/no-explicit-any */
let db: any;
let client: PGlite;
const at = new Date("2026-12-14T15:00:00Z");
let n = 0;

beforeAll(async () => {
  ({ db, client } = await freshDb());
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterAll(() => client.close());

// Spec 5.1 to 5.3, typed out by hand.
const SPEC = {
  trade: {
    states: ["planned", "submitted", "open", "closing", "closed", "rejected", "cancelled"],
    legal: ["planned>submitted", "planned>cancelled", "planned>rejected", "submitted>open", "submitted>rejected",
      "submitted>cancelled", "open>closing", "open>closed", "closing>closed"],
  },
  confirmation: {
    states: ["pending", "accepted", "declined", "superseded", "expired"],
    legal: ["pending>pending", "pending>accepted", "pending>declined", "pending>superseded", "pending>expired"],
  },
  job: { states: ["started", "succeeded", "skipped", "failed"], legal: ["started>succeeded", "started>skipped", "started>failed"] },
} as const;

/** Inserts a row straight into a given state (raw seed; the transition code is not the thing being seeded). */
async function seed(m: "trade" | "confirmation" | "job", status: string, extra: Record<string, unknown> = {}): Promise<number> {
  n++;
  if (m === "trade") {
    const [src] = await db.insert(schema.sources).values({ name: `s${n}`, domain: `s${n}.test`, tier: 1, base_trust: 0.5, current_trust: 0.5 }).returning();
    const [ni] = await db.insert(schema.news_items).values({ source_id: src.id, url: "https://x.test/a", title: "t" }).returning();
    const [ev] = await db.insert(schema.events).values({ news_item_id: ni.id, ticker: `Q${n}`, event_type: "x", direction: "bullish", materiality: 3,
      surprise: 3, confirmed: true, novelty: "new", priced_in: "low", summary: "s", prompt_version: "v", model: "m" }).returning();
    const [r] = await db.insert(schema.trades).values({ trade_code: `QA${n}`, ticker: `Q${n}`, status, primary_event_id: ev.id, entry_reason: "r", ...extra }).returning();
    return r.id;
  }
  if (m === "confirmation") {
    const [r] = await db.insert(schema.pending_confirmations).values({ ref_code: `QR${n}`, kind: "rule_change", tier: 2, status, ...extra }).returning();
    return r.id;
  }
  const [r] = await db.insert(schema.job_runs).values({ job_name: `j${n}`, trading_date: "2026-12-14", status, started_at: at, ...extra }).returning();
  return r.id;
}
const tbl = (m: string): any => ({ trade: schema.trades, confirmation: schema.pending_confirmations, job: schema.job_runs })[m];
const statusOf = async (m: string, id: number) => (await db.select().from(tbl(m)).where(sql`id = ${id}`))[0].status as string;
const auditOf = async (m: string, id: number) =>
  (await db.select().from(schema.state_transitions).where(sql`machine = ${m} and entity_id = ${id}`)) as { from_state: string | null; to_state: string }[];

describe("QA state: every (from, to) pair, per the spec tables", () => {
  for (const m of ["trade", "confirmation", "job"] as const) {
    const { states, legal } = SPEC[m];
    for (const from of states) for (const to of states) {
      const isLegal = (legal as readonly string[]).includes(`${from}>${to}`);
      it(`${m}: ${from} -> ${to} is ${isLegal ? "allowed" : "refused"}`, async () => {
        const id = await seed(m, from);
        const run = () => transition(db, m, id, to as never, { from: from as never, reason: "qa", at });
        if (isLegal) {
          const row = await run();
          expect(row.status).toBe(to);
          expect(await statusOf(m, id)).toBe(to);
          expect(await auditOf(m, id)).toEqual([expect.objectContaining({ from_state: from, to_state: to })]);
        } else {
          await expect(run()).rejects.toBeInstanceOf(InvalidTransitionError);
          expect(await statusOf(m, id)).toBe(from); // untouched
          expect(await auditOf(m, id)).toHaveLength(0); // no audit row for a refused move
        }
      });
    }
  }
  it("terminal states have no way out (every machine)", () => {
    for (const m of ["trade", "confirmation", "job"] as const) {
      const outs = new Set(SPEC[m].legal.map((e) => e.split(">")[0]));
      const terminal = SPEC[m].states.filter((s) => !outs.has(s));
      expect(terminal.length).toBeGreaterThan(0);
    }
  });
});

describe("QA state: creation, caller lies about the state, repeats, concurrency", () => {
  it("createWithState refuses every non-initial state", async () => {
    for (const s of ["submitted", "open", "closing", "closed", "rejected", "cancelled"]) {
      await expect(createWithState(db, "trade", { trade_code: `X${s}`, ticker: `X${s}` } as never, s as never, "r", at)).rejects.toBeInstanceOf(InvalidTransitionError);
    }
    await expect(createWithState(db, "confirmation", { ref_code: "Zacc", kind: "rule_change", tier: 2 } as never, "accepted" as never, "r", at)).rejects.toBeInstanceOf(InvalidTransitionError);
    await expect(createWithState(db, "job", { job_name: "z", trading_date: "2026-12-14" } as never, "succeeded" as never, "r", at)).rejects.toBeInstanceOf(InvalidTransitionError);
  });
  it("createWithState writes the row and its first audit row together", async () => {
    const id = await createWithState(db, "trade", { trade_code: "QNEW", ticker: "QNEW" } as never, "planned", "approved", at);
    const a = await auditOf("trade", id);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ from_state: null, to_state: "planned" });
  });
  it("caller passes the wrong 'from' (row is elsewhere): ConcurrentUpdateError, row and audit unchanged", async () => {
    const id = await seed("trade", "open");
    await expect(transition(db, "trade", id, "closed", { from: "closing", reason: "x", at })).rejects.toBeInstanceOf(ConcurrentUpdateError);
    expect(await statusOf("trade", id)).toBe("open");
    expect(await auditOf("trade", id)).toHaveLength(0);
  });
  it("unknown id: ConcurrentUpdateError", async () => {
    await expect(transition(db, "trade", 99999999, "open", { from: "submitted", reason: "x", at })).rejects.toBeInstanceOf(ConcurrentUpdateError);
  });
  it("same move twice (sequential): second is a no-op, exactly one audit row", async () => {
    const id = await seed("trade", "planned");
    await transition(db, "trade", id, "submitted", { from: "planned", reason: "a", at });
    const again = await transition(db, "trade", id, "submitted", { from: "planned", reason: "b", at });
    expect(again.status).toBe("submitted");
    expect(await auditOf("trade", id)).toHaveLength(1);
  });
  it("two competing moves out of 'open' at the same time: one wins, the other fails, one audit row, no double state", async () => {
    const id = await seed("trade", "open");
    const a = transition(db, "trade", id, "closing", { from: "open", reason: "sell", at });
    const b = transition(db, "trade", id, "closed", { from: "open", reason: "stop", at });
    const r = await Promise.allSettled([a, b]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const lost = r.find((x) => x.status === "rejected") as PromiseRejectedResult;
    expect(lost.reason).toBeInstanceOf(ConcurrentUpdateError);
    expect(await auditOf("trade", id)).toHaveLength(1);
    expect(["closing", "closed"]).toContain(await statusOf("trade", id));
  });
  it("ten simultaneous identical moves: all settle, exactly one audit row", async () => {
    const id = await seed("trade", "submitted");
    const rs = await Promise.allSettled(Array.from({ length: 10 }, () => transition(db, "trade", id, "open", { from: "submitted", reason: "fill", at })));
    expect(rs.every((x) => x.status === "fulfilled" || (x as PromiseRejectedResult).reason instanceof ConcurrentUpdateError)).toBe(true);
    expect(await auditOf("trade", id)).toHaveLength(1);
  });
  it("patch cannot smuggle a different status (status column is set last)", async () => {
    const id = await seed("trade", "planned");
    await transition(db, "trade", id, "submitted", { from: "planned", reason: "p", at, patch: { status: "closed" } as never });
    expect(await statusOf("trade", id)).toBe("submitted");
  });
  it("patch is applied in the same move", async () => {
    const id = await seed("trade", "planned");
    const row = await transition(db, "trade", id, "cancelled", { from: "planned", reason: "p", at, patch: { exit_reason_text: "plan stale" } });
    expect(row.exit_reason_text).toBe("plan stale");
  });
});

describe("QA state: compare-and-set at the database (another session moves the row between our read and our write)", () => {
  // PGlite has one connection, so a real race cannot happen. This simulates the worst case: after our SELECT, the row changes.
  const racy = (otherStatus: string) => ({
    transaction: (cb: (tx: any) => Promise<unknown>) => db.transaction((tx: any) => cb(new Proxy(tx, {
      get: (t, k) => k === "select" ? () => ({ from: (tb: any) => ({ where: async (w: any) => {
        const rows = await t.select().from(tb).where(w);
        await t.execute(sql`update trades set status = ${otherStatus} where id = (select max(id) from trades)`); // someone else got there first
        return rows;
      } }) }) : (t as any)[k],
    }))),
  });
  it("a lost race throws ConcurrentUpdateError and writes neither the new state nor an audit row", async () => {
    const id = await seed("trade", "open");
    await expect(transition(racy("closing") as any, "trade", id, "closed", { from: "open", reason: "stop", at })).rejects.toBeInstanceOf(ConcurrentUpdateError);
    expect(await statusOf("trade", id)).toBe("open"); // our transaction (with the simulated rival write) rolled back
    expect(await auditOf("trade", id)).toHaveLength(0);
  });
});

describe("QA state: rollback when the audit row cannot be written", () => {
  it("the status change is undone as well (no move without a record)", async () => {
    const id = await seed("trade", "planned");
    await client.exec(`create function qa_fail() returns trigger language plpgsql as $$ begin raise exception 'qa audit failure'; end $$;
      create trigger qa_audit_fail before insert on state_transitions for each row execute function qa_fail();`);
    try {
      await expect(transition(db, "trade", id, "submitted", { from: "planned", reason: "x", at, patch: { entry_qty: 5 } })).rejects.toThrow();
      expect(await statusOf("trade", id)).toBe("planned");
      const [row] = await db.select().from(schema.trades).where(sql`id = ${id}`);
      expect(row.entry_qty).toBeNull(); // patch undone too
      await expect(createWithState(db, "trade", { trade_code: "QRB", ticker: "QRB" } as never, "planned", "r", at)).rejects.toThrow();
      expect(await db.select().from(schema.trades).where(sql`ticker = 'QRB'`)).toHaveLength(0); // no orphan row
      const claim = claimJobRun(db, { jobName: "rollback-job", tradingDate: "2026-12-14", at });
      await expect(claim).rejects.toThrow();
      expect(await db.select().from(schema.job_runs).where(sql`job_name = 'rollback-job'`)).toHaveLength(0); // claim undone
    } finally {
      await client.exec("drop trigger qa_audit_fail on state_transitions; drop function qa_fail();");
    }
    // the same move works once the audit table works again (nothing stuck)
    await transition(db, "trade", id, "submitted", { from: "planned", reason: "x", at });
    expect(await statusOf("trade", id)).toBe("submitted");
  });
  it("the audit table itself refuses UPDATE and DELETE", async () => {
    const id = await seed("job", "started");
    await transition(db, "job", id, "failed", { from: "started", reason: "x", at });
    await expect(client.query("update state_transitions set reason = 'edited'")).rejects.toThrow();
    await expect(client.query("delete from state_transitions")).rejects.toThrow();
  });
});

describe("QA state: confirmation counters", () => {
  const bump = (r: number, rounds: number) => ({ reminder_count: r, rounds });
  it("pending -> pending allowed at reminder_count 7, refused at 8", async () => {
    const ok = await seed("confirmation", "pending", { reminder_count: 7 });
    await transition(db, "confirmation", ok, "pending", { from: "pending", reason: "remind", at, patch: bump(8, 0) });
    expect((await db.select().from(schema.pending_confirmations).where(sql`id = ${ok}`))[0].reminder_count).toBe(8);
    await expect(transition(db, "confirmation", ok, "pending", { from: "pending", reason: "remind", at })).rejects.toBeInstanceOf(InvalidTransitionError);
  });
  it("pending -> pending allowed at rounds 4, refused at 5", async () => {
    const id = await seed("confirmation", "pending", { rounds: 4 });
    await transition(db, "confirmation", id, "pending", { from: "pending", reason: "q", at, patch: bump(0, 5) });
    await expect(transition(db, "confirmation", id, "pending", { from: "pending", reason: "q", at })).rejects.toBeInstanceOf(InvalidTransitionError);
  });
  it("a capped confirmation can still end (accepted, declined, expired)", async () => {
    for (const to of ["accepted", "declined", "expired", "superseded"] as const) {
      const id = await seed("confirmation", "pending", { reminder_count: 8, rounds: 5 });
      await transition(db, "confirmation", id, to, { from: "pending", reason: "end", at });
      expect(await statusOf("confirmation", id)).toBe(to);
    }
  });
});

describe("QA state: job claims", () => {
  const key = (jobName: string, slot?: string, tradingDate = "2026-12-14") => ({ jobName, tradingDate, slot, at });
  it("first claim wins, duplicate does not, audit has one 'started' row", async () => {
    const a = await claimJobRun(db, key("decideA"));
    const b = await claimJobRun(db, key("decideA"));
    expect(a.claimed).toBe(true);
    expect(b).toEqual({ claimed: false });
    const id = (a as { runId: number }).runId;
    expect(await auditOf("job", id)).toHaveLength(1);
    expect(await db.select().from(schema.job_runs).where(sql`job_name = 'decideA'`)).toHaveLength(1);
  });
  it("20 simultaneous claims: exactly one winner", async () => {
    const rs = await Promise.all(Array.from({ length: 20 }, () => claimJobRun(db, key("burst"))));
    expect(rs.filter((r) => r.claimed)).toHaveLength(1);
  });
  it("different date, slot or job name are separate claims; default slot is 'main'", async () => {
    expect((await claimJobRun(db, key("dim", "main"))).claimed).toBe(true);
    expect((await claimJobRun(db, key("dim"))).claimed).toBe(false); // slot defaults to main
    expect((await claimJobRun(db, key("dim", "catchup-1"))).claimed).toBe(true);
    expect((await claimJobRun(db, key("dim", "main", "2026-12-15"))).claimed).toBe(true);
    expect((await claimJobRun(db, key("dim2"))).claimed).toBe(true);
  });
  it("a finished slot cannot be claimed again (failed, skipped, succeeded)", async () => {
    for (const to of ["succeeded", "failed", "skipped"] as const) {
      const c = await claimJobRun(db, key(`fin-${to}`));
      await finishJobRun(db, (c as { runId: number }).runId, to, { reason: "x", at, error: to === "failed" ? "boom" : undefined });
      expect((await claimJobRun(db, key(`fin-${to}`))).claimed).toBe(false);
    }
  });
  it("finishJobRun twice with the same result is a no-op; with a different result it fails", async () => {
    const c = (await claimJobRun(db, key("fin2"))) as { runId: number };
    await finishJobRun(db, c.runId, "succeeded", { reason: "x", at });
    await finishJobRun(db, c.runId, "succeeded", { reason: "x", at });
    await expect(finishJobRun(db, c.runId, "failed", { reason: "x", at })).rejects.toBeInstanceOf(ConcurrentUpdateError);
    expect(await auditOf("job", c.runId)).toHaveLength(2); // claimed + succeeded
  });
  it("finish stores finished_at, error and detail", async () => {
    const c = (await claimJobRun(db, key("fin3"))) as { runId: number };
    await finishJobRun(db, c.runId, "failed", { reason: "e", at, error: "boom", detail: { k: 1 } });
    const [r] = await db.select().from(schema.job_runs).where(sql`id = ${c.runId}`);
    expect(r.error).toBe("boom");
    expect(r.detail).toEqual({ k: 1 });
    expect(r.finished_at).toEqual(at);
  });
});

describe("QA state: stale runs (6 minute timeout)", () => {
  const ago = (min: number, s = 0) => new Date(at.getTime() - (min * 60 + s) * 1000);
  it("5:59 old is left alone, exactly 6:00 is left alone, 6:01 is failed with timed_out", async () => {
    const a = await seed("job", "started", { started_at: ago(5, 59) });
    const b = await seed("job", "started", { started_at: ago(6) });
    const c = await seed("job", "started", { started_at: ago(6, 1) });
    const done = await failTimedOutRuns(db, at);
    expect(done).toContain(c);
    expect(done).not.toContain(a);
    expect(done).not.toContain(b);
    expect(await statusOf("job", a)).toBe("started");
    expect(await statusOf("job", c)).toBe("failed");
    const [row] = await db.select().from(schema.job_runs).where(sql`id = ${c}`);
    expect(row.error).toBe("timed_out");
    expect((await auditOf("job", c)).at(-1)).toMatchObject({ from_state: "started", to_state: "failed" });
  });
  it("finished runs are never touched, a second sweep finds nothing new", async () => {
    const ok = await seed("job", "succeeded", { started_at: ago(60) });
    const old = await seed("job", "started", { started_at: ago(30) });
    const first = await failTimedOutRuns(db, at);
    expect(first).toContain(old);
    expect(first).not.toContain(ok);
    expect(await failTimedOutRuns(db, at)).not.toContain(old);
    expect(await statusOf("job", ok)).toBe("succeeded");
  });
  it("a slot that timed out stays claimed (a failed slot is never re-run in place, 5.3)", async () => {
    const c = (await claimJobRun(db, { jobName: "stale-slot", tradingDate: "2026-12-14", at: ago(10) })) as { runId: number };
    await failTimedOutRuns(db, at);
    expect(await statusOf("job", c.runId)).toBe("failed");
    expect((await claimJobRun(db, { jobName: "stale-slot", tradingDate: "2026-12-14", at })).claimed).toBe(false);
    expect((await claimJobRun(db, { jobName: "stale-slot", tradingDate: "2026-12-14", slot: "catchup-1", at })).claimed).toBe(true);
  });
  it("job finishing at the same moment as the sweep: the sweep skips it without throwing", async () => {
    const id = await seed("job", "started", { started_at: ago(20) });
    const [done, fin] = await Promise.allSettled([failTimedOutRuns(db, at), finishJobRun(db, id, "succeeded", { reason: "x", at })]);
    expect(done.status).toBe("fulfilled");
    expect(["succeeded", "failed"]).toContain(await statusOf("job", id));
    expect((await auditOf("job", id)).filter((a) => a.to_state !== "started")).toHaveLength(1);
    void fin;
  });
});

describe("QA state: closeTradeFromFilledStop", () => {
  it("open -> closed with stop_loss, exit fields and exact P&L", async () => {
    const id = await seed("trade", "open", { entry_price: "50.00", entry_qty: 10 });
    const row = await closeTradeFromFilledStop(db, id, { price: 48, qty: 10, at, entryPrice: 50 });
    expect(row.status).toBe("closed");
    expect(row.exit_reason_code).toBe("stop_loss");
    expect(Number(row.pnl_usd)).toBeCloseTo(-20, 6);
    expect(Number(row.pnl_pct)).toBeCloseTo(-4, 6);
    expect(Number(row.exit_price)).toBe(48);
    expect((await auditOf("trade", id)).at(-1)).toMatchObject({ from_state: "open", to_state: "closed" });
  });
  it("repeat is a no-op, not a second close or second audit row", async () => {
    const id = await seed("trade", "open", { entry_price: "50.00", entry_qty: 10 });
    await closeTradeFromFilledStop(db, id, { price: 48, qty: 10, at, entryPrice: 50 });
    await closeTradeFromFilledStop(db, id, { price: 40, qty: 10, at, entryPrice: 50 });
    expect(await auditOf("trade", id)).toHaveLength(1);
    const [r] = await db.select().from(schema.trades).where(sql`id = ${id}`);
    expect(Number(r.exit_price)).toBe(48); // first fill is kept
  });
  it("refused from every state other than open", async () => {
    for (const s of ["planned", "submitted", "rejected", "cancelled"]) {
      const id = await seed("trade", s);
      await expect(closeTradeFromFilledStop(db, id, { price: 48, qty: 1, at, entryPrice: 50 })).rejects.toBeInstanceOf(ConcurrentUpdateError);
      expect(await statusOf("trade", id)).toBe(s);
    }
  });
  it("a trade in 'closing' (our own sell is in flight) is not closed by the stop path", async () => {
    const id = await seed("trade", "closing");
    await expect(closeTradeFromFilledStop(db, id, { price: 48, qty: 1, at, entryPrice: 50 })).rejects.toBeInstanceOf(ConcurrentUpdateError);
    expect(await statusOf("trade", id)).toBe("closing");
  });
  it("unknown entry price: P&L stays null, not zero", async () => {
    const id = await seed("trade", "open", { entry_qty: 3 });
    const row = await closeTradeFromFilledStop(db, id, { price: 48, qty: 3, at, entryPrice: null });
    expect(row.pnl_usd).toBeNull();
    expect(row.pnl_pct).toBeNull();
  });
  it("race: our sell and the stop path both try to leave 'open'; exactly one wins", async () => {
    const id = await seed("trade", "open", { entry_price: "50.00", entry_qty: 10 });
    const r = await Promise.allSettled([
      transition(db, "trade", id, "closing", { from: "open", reason: "time_limit", at }),
      closeTradeFromFilledStop(db, id, { price: 48, qty: 10, at, entryPrice: 50 }),
    ]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await auditOf("trade", id)).toHaveLength(1);
  });
});
