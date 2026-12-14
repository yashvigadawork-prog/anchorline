// QA (independent). T-K9-14: the public health page shows status words only, never a value, host or error text.
// Written 12 Dec 2026 against src/lib/jobs/health.ts (added during Step 1/2 by another agent).
import { describe, expect, it } from "vitest";
import { getHealth } from "@/lib/jobs/health";

const CANARY_ENV: Record<string, string> = {
  ALPACA_KEY_ID: "CANARY-key-id-Zq7", ALPACA_SECRET_KEY: "CANARY-secret-Zq7", ALPACA_BASE_URL: "https://paper-api.alpaca.markets",
  DATABASE_URL: "postgresql://CANARY_user:CANARY-pw-Zq7@ep-canary.example.neon.tech/db", DATABASE_URL_READONLY: "postgresql://CANARY_ro:CANARY-ropw-Zq7@ep-canary-ro.example.neon.tech/db",
  CRON_SECRET: "CANARY-cron-Zq7", SYSTEM_EMAIL_APP_PASSWORD: "CANARY-mail-Zq7", GEMINI_API_KEY: "CANARY-gem-Zq7", APP_ENV: "local",
  REPORT_TO_EMAIL: "canary-person@canary-example.test", KARTHIK_SENDER_EMAIL: "canary-k@canary-example.test",
};
const now = () => new Date("2026-12-14T15:00:00Z");

describe("[T-K9-14] health output holds status words and job names only", () => {
  it("healthy: fixed keys only, no canary anywhere", async () => {
    const h = await getHealth({ env: CANARY_ENV, now, readJobs: async () => [{ name: "monitor", lastStatus: "succeeded", lastRunAt: "2026-12-14T14:45:00.000Z" }], pingBroker: async () => undefined });
    expect(h).toMatchObject({ status: "ok", appEnv: "local", database: "ok", broker: "ok" });
    expect(Object.keys(h).sort()).toEqual(["appEnv", "broker", "database", "jobs", "status", "time"]);
    expect(JSON.stringify(h)).not.toMatch(/CANARY|canary|neon|alpaca|@|postgres/i);
  });
  it("failures carrying secrets in their messages: only the word 'error' comes out", async () => {
    const boom = (m: string) => async () => { throw new Error(`${m} ${CANARY_ENV.DATABASE_URL_READONLY} ${CANARY_ENV.ALPACA_SECRET_KEY}`); };
    const h = await getHealth({ env: CANARY_ENV, now, readJobs: boom("db"), pingBroker: boom("broker") });
    expect(h).toMatchObject({ status: "degraded", database: "error", broker: "error", jobs: [] });
    expect(JSON.stringify(h)).not.toMatch(/CANARY|canary|neon|postgres/i);
  });
  it("nothing configured: 'not_configured', status ok, no call is made", async () => {
    let calls = 0;
    const h = await getHealth({ env: { APP_ENV: "local" }, now, readJobs: async () => { calls++; return []; }, pingBroker: async () => { calls++; } });
    expect(h).toMatchObject({ status: "ok", database: "not_configured", broker: "not_configured" });
    expect(calls).toBe(0);
  });
  it("simulation mode never pings the real broker even when keys are present", async () => {
    let pinged = false;
    const h = await getHealth({ env: { ...CANARY_ENV, SIMULATION_MODE: "true" }, now, readJobs: async () => [], pingBroker: async () => { pinged = true; } });
    expect(pinged).toBe(false);
    expect(h.broker).toBe("not_configured");
  });
  it("blank key counts as not configured (a blank must not look 'set')", async () => {
    let pinged = false;
    await getHealth({ env: { ...CANARY_ENV, ALPACA_KEY_ID: "  " }, now, readJobs: async () => [], pingBroker: async () => { pinged = true; } });
    expect(pinged).toBe(false);
  });
  it("job rows expose a name, a status and a time: nothing else (no error text, no detail)", async () => {
    const h = await getHealth({ env: CANARY_ENV, now, readJobs: async () => [{ name: "decide", lastStatus: "failed", lastRunAt: null }], pingBroker: async () => undefined });
    expect(h.jobs).toEqual([{ name: "decide", lastStatus: "failed", lastRunAt: null }]);
  });
});
