// Backend B, wave 0: job runtime (ARCHITECTURE 14.2). PGlite + SimBroker + FakeClock; handlers are replaced by spies.
import { afterEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { SimBroker } from "@/lib/broker/sim";
import { readBrakes, type Env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { createFakeClock } from "@/lib/market/clock";
import { toTradingDay } from "@/lib/market/calendar";
import type { JobDeps } from "@/lib/jobs/context";
import { dueCatchups } from "@/lib/jobs/catchup";
import { holdsLease } from "@/lib/jobs/lease";
import { JOB_HANDLERS } from "@/lib/jobs/registry";
import { claimJob, executeClaimed, resolveSlot, runJob } from "@/lib/jobs/runner";
import { handleJobTrigger } from "@/lib/jobs/trigger";
import { freshDb } from "./_db-test-utils";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const MON = "2026-12-14T15:00:00Z"; // Monday, market open
const SECRET = "s".repeat(48);
const CAL = ["2026-12-14", "2026-12-15"].map((date) => toTradingDay({ date, open: "09:30", close: "16:00" }));

const SOURCE: Record<string, string> = {
  CRON_SECRET: SECRET, SIMULATION_MODE: "true", ALPACA_BASE_URL: "https://paper-api.alpaca.markets",
  ALPACA_DATA_URL: "https://data.alpaca.markets", GEMINI_MODEL_FAST: "f", GEMINI_MODEL_SMART: "m",
  DATABASE_URL: "x", DATABASE_URL_READONLY: "x", SYSTEM_EMAIL_ADDRESS: "a@b.co", SMTP_HOST: "h", SMTP_PORT: "465",
  IMAP_HOST: "h", IMAP_PORT: "993", MAIL_IGNORE_BEFORE: "2026-12-01T00:00:00Z", REPORT_TO_EMAIL: "a@b.co",
  KARTHIK_SENDER_EMAIL: "k@b.co", ADMIN_ALERT_EMAIL: "a@b.co", TAVILY_API_KEY: "x", FIRECRAWL_API_KEY: "x",
  SEC_USER_AGENT: "x", APP_ENV: "test", APP_BASE_URL: "https://x.test", PILOT_START_DATE: "2026-12-14", PILOT_END_DATE: "2026-12-18",
  TRADING_ENABLED: "false", DRY_RUN: "true", CLOSE_ALL_AT_PILOT_END: "true",
};

async function setup() {
  const { db: raw, client } = await freshDb();
  const db = raw as unknown as Db;
  const clock = createFakeClock(new Date(MON));
  const broker = new SimBroker({ clock, calendar: CAL });
  const deps = { db, broker, clock, env: {} as Env, brakes: readBrakes({}), llm: null, mailer: null, news: { primaries: [], fallbacks: [] } } as JobDeps;
  await db.insert(s.cycles).values({ trading_date: "2026-12-14", status: "ready", stage: "ready" });
  return { db, raw, client, clock, deps: deps as JobDeps & { clock: typeof clock } };
}
const spy = (key: keyof typeof JOB_HANDLERS, impl: (typeof JOB_HANDLERS)[typeof key]) => { JOB_HANDLERS[key] = impl; };
const orig = { ...JOB_HANDLERS };
afterEach(() => Object.assign(JOB_HANDLERS, orig));
const req = (name: string, opts: { auth?: string; method?: string; q?: string } = {}) =>
  new Request(`http://x/api/jobs/${name}${opts.q ?? ""}`, { method: opts.method ?? "POST", headers: opts.auth ? { authorization: opts.auth } : {} });

describe("route", () => {
  it("rejects missing or wrong token with 401 before anything else", async () => {
    const { deps } = await setup();
    const o = { source: SOURCE, makeDeps: async () => deps, schedule: () => {} };
    expect((await handleJobTrigger(req("execute"), "execute", o)).status).toBe(401);
    expect((await handleJobTrigger(req("execute", { auth: "Bearer wrong" }), "execute", o)).status).toBe(401);
    expect((await handleJobTrigger(req("execute", { auth: `Bearer ${SECRET}` }), "execute", { ...o, source: { ...SOURCE, CRON_SECRET: "" } })).status).toBe(401);
  });
  it("unknown job 404, bad slot 400, GET is not exported", async () => {
    const { deps } = await setup();
    const o = { source: SOURCE, makeDeps: async () => deps, schedule: () => {} };
    const auth = `Bearer ${SECRET}`;
    expect((await handleJobTrigger(req("nope", { auth }), "nope", o)).status).toBe(404);
    expect((await handleJobTrigger(req("execute", { auth, q: "?slot=BAD_SLOT" }), "execute", o)).status).toBe(400);
    const mod = await import("@/app/api/jobs/[name]/route");
    expect("GET" in mod).toBe(false);
    expect(typeof mod.POST).toBe("function");
  });
  it("202 then runs once; a duplicate trigger answers 200 and does not run again", async () => {
    const { deps, db } = await setup();
    const handler = vi.fn(async () => ({ status: "succeeded" as const }));
    spy("monitor", handler);
    const later: (() => Promise<unknown>)[] = [];
    const o = { source: SOURCE, makeDeps: async () => deps, schedule: (w: () => Promise<unknown>) => { later.push(w); } };
    const auth = `Bearer ${SECRET}`;
    const r1 = await handleJobTrigger(req("monitor", { auth }), "monitor", o);
    expect(r1.status).toBe(202);
    expect(await r1.json()).toMatchObject({ accepted: true });
    expect(handler).not.toHaveBeenCalled(); // work happens after the reply
    const r2 = await handleJobTrigger(req("monitor", { auth }), "monitor", o);
    expect(r2.status).toBe(200);
    expect(await r2.json()).toEqual({ duplicate: true });
    await Promise.all(later.map((w) => w()));
    expect(handler).toHaveBeenCalledTimes(1);
    const rows = await db.select().from(s.job_runs);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ job_name: "monitor", slot: "1500", status: "succeeded" });
  });
  it("missing brakes do not stop the run (decision B)", async () => {
    const { deps } = await setup();
    const r = await handleJobTrigger(req("monitor", { auth: `Bearer ${SECRET}` }), "monitor", { source: SOURCE, makeDeps: async () => deps, schedule: () => {} });
    expect(r.status).toBe(202);
  });
  it("non-paper broker URL gives 500 and no work", async () => {
    const { deps } = await setup();
    const r = await handleJobTrigger(req("monitor", { auth: `Bearer ${SECRET}` }), "monitor", { source: { ...SOURCE, ALPACA_BASE_URL: "https://api.alpaca.markets" }, makeDeps: async () => deps, schedule: () => {} });
    expect(r.status).toBe(500);
  });
  it("database failure gives 503", async () => {
    const r = await handleJobTrigger(req("monitor", { auth: `Bearer ${SECRET}` }), "monitor", { source: SOURCE, makeDeps: async () => { throw new Error("db down"); }, schedule: () => {} });
    expect(r.status).toBe(503);
  });
});

describe("runner and lease", () => {
  it("resolves slots", async () => {
    const { deps, db } = await setup();
    expect(await resolveSlot("monitor", new Date("2026-12-14T15:07:00Z"), db)).toBe("1500");
    expect(await resolveSlot("monitor", new Date("2026-12-14T14:00:00Z"), db)).toBe("pre-1400");
    expect(await resolveSlot("email-intake", new Date("2026-12-14T15:07:00Z"), db)).toBe("1505");
    expect(await resolveSlot("execute", deps.clock.now(), db)).toBe("1435");
    expect(await resolveSlot("decide", deps.clock.now(), db)).toBe("sync");
    await runJob("decide", undefined, deps);
    expect(await resolveSlot("decide", deps.clock.now(), db)).toBe("collect");
  });
  it("lease: only the lowest started run in the group proceeds; stale rows do not hold it", async () => {
    const { deps, db } = await setup();
    const a = await claimJob("monitor", "1500", deps);
    const b = await claimJob("execute", "1435", deps);
    if (!a.claimed || !b.claimed) throw new Error("claim");
    const h = vi.fn(async () => ({ status: "succeeded" as const }));
    spy("monitor", h); spy("execute", h);
    const rb = await executeClaimed(b.run, deps); // b has the higher id: busy
    expect(rb).toMatchObject({ status: "skipped", reason: "lease_busy" });
    expect(h).not.toHaveBeenCalled();
    expect(await executeClaimed(a.run, deps)).toMatchObject({ status: "succeeded" });
    // stale holder: 7 minutes later the old started row no longer blocks
    const c = await claimJob("monitor", "1515", deps);
    if (!c.claimed) throw new Error("claim");
    expect(await holdsLease(db, "trading", c.run.runId, deps.clock.now())).toBe(true);
    deps.clock.advance(7 * 60_000);
    const d = await claimJob("sweep", "x1", deps);
    if (!d.claimed) throw new Error("claim");
    expect(await holdsLease(db, "trading", d.run.runId, deps.clock.now())).toBe(true); // c is stale
  });
  it("a stale started run is marked failed (timed_out) by the next execution", async () => {
    const { deps, db } = await setup();
    const a = await claimJob("postclose", "old", deps);
    if (!a.claimed) throw new Error("claim");
    deps.clock.advance(7 * 60_000);
    spy("email-intake", async () => ({ status: "succeeded" }));
    await runJob("email-intake", undefined, deps);
    const [row] = await db.select().from(s.job_runs).where(eq(s.job_runs.id, a.run.runId));
    expect(row).toMatchObject({ status: "failed", error: "timed_out" });
  });
  it("never rethrows: a throwing handler gives failed plus one queued alert", async () => {
    const { deps, db } = await setup();
    spy("monitor", async () => { throw new Error("boom postgres://u:pw@h/db"); });
    const r = await runJob("monitor", "1500", deps);
    expect(r).toMatchObject({ status: "failed" });
    expect(JSON.stringify(r)).not.toContain("pw@");
    const alerts = await db.select().from(s.emails);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ category: "admin_alert", direction: "outbound", sent_at: null });
    spy("monitor", async () => { throw new Error("boom2"); });
    await runJob("monitor", "1515", deps); // same key, same day: still one alert
    expect(await db.select().from(s.emails)).toHaveLength(1);
  });
  it("non-trading day skips order jobs but not email-intake", async () => {
    const { deps, db, clock } = await setup();
    clock.set(new Date("2026-12-13T15:00:00Z")); // Sunday
    const h = vi.fn(async () => ({ status: "succeeded" as const }));
    spy("monitor", h); spy("email-intake", h);
    expect(await runJob("monitor", "1500", deps)).toMatchObject({ status: "skipped", reason: "not_trading_day" });
    expect(await runJob("email-intake", undefined, deps)).toMatchObject({ status: "succeeded" });
    expect(h).toHaveBeenCalledTimes(1);
    expect((await db.select().from(s.job_runs)).length).toBe(2);
  });
  it("a handler receives a fresh reconcile and a deadline", async () => {
    const { deps } = await setup();
    let seen: unknown;
    spy("monitor", async (run) => { seen = run; return { status: "succeeded" }; });
    await runJob("monitor", "1500", deps);
    expect(seen).toMatchObject({ jobName: "monitor", tradingDate: "2026-12-14", isTradingDay: true, late: false });
    expect((seen as { recon: { status: string } }).recon.status).toBe("fresh");
  });
});

describe("catch-up", () => {
  it("missed send-report after 13:35 gives catchup-1; done or running gives nothing; capped at 3", async () => {
    const { deps, db } = await setup();
    const now = new Date("2026-12-14T13:40:00Z");
    expect(await dueCatchups(db, now, CAL)).toEqual([{ job: "send-report", slot: "catchup-1" }]);
    expect(await dueCatchups(db, new Date("2026-12-14T13:30:00Z"), CAL)).toEqual([]);
    for (const slot of ["catchup-1", "catchup-2", "catchup-3"]) {
      await db.insert(s.job_runs).values({ job_name: "send-report", trading_date: "2026-12-14", slot, status: "failed" });
    }
    expect(await dueCatchups(db, now, CAL)).toEqual([]);
    void deps;
  });
  it("send-report that succeeded is not due; execute due 10 min after open until open+2h; none on a non-trading day", async () => {
    const { db } = await setup();
    await db.insert(s.job_runs).values({ job_name: "send-report", trading_date: "2026-12-14", slot: "1330", status: "succeeded" });
    expect(await dueCatchups(db, new Date("2026-12-14T14:00:00Z"), CAL)).toEqual([]);
    expect((await dueCatchups(db, new Date("2026-12-14T14:45:00Z"), CAL)).map((x) => x.job)).toEqual(["execute"]);
    expect(await dueCatchups(db, new Date("2026-12-14T16:45:00Z"), CAL)).toEqual([]);
    expect(await dueCatchups(db, new Date("2026-12-13T14:45:00Z"), CAL)).toEqual([]);
  });
});
