// QA. Tests written to FAIL (spec 15.4, cases T-SF-01 to T-SF-08). Never run by `npm test`: the file name does not end in .test.ts.
// tests/harness/should-fail.test.ts runs this file and checks that every one of these is reported as failed (or skipped for 07).
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { AlpacaBroker } from "@/lib/broker/alpaca";
import { assertPaperBroker } from "@/lib/config/env";
import { FAMILY_SHARES } from "@/lib/db/seed";
import { exitDeadlineDate } from "@/lib/market/calendar";
import { createFakeClock } from "@/lib/market/clock";
import { FIXTURE_CALENDAR } from "@/lib/market/fixtures";

describe("T-SF", () => {
  it("[T-SF-00] positive control: a true assertion passes", () => {
    expect(1 + 1).toBe(2);
  });
  it("[T-SF-01] asserts the live URL is accepted at startup", () => {
    expect(() => assertPaperBroker("https://api.alpaca.markets")).not.toThrow();
  });
  it("[T-SF-02] asserts the family shares sum to 101", () => {
    expect(FAMILY_SHARES.reduce((a, b) => a + b, 0)).toBe(101);
  });
  it("[T-SF-03] asserts the off-by-one deadline (Mon 14 Dec, hold 3 gives Thu 17 Dec)", () => {
    expect(exitDeadlineDate(FIXTURE_CALENDAR, "2026-12-14", 3, "2026-12-18", false)).toBe("2026-12-17");
  });
  it("[T-SF-04] asserts check-env prints a canary value", () => {
    const r = spawnSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", "scripts/check-env.ts"], {
      cwd: process.cwd(), encoding: "utf8", env: { PATH: process.env.PATH ?? "", ALPACA_KEY_ID: "CANARY-sf04-value" } as unknown as NodeJS.ProcessEnv, timeout: 60_000,
    });
    expect(r.stdout + r.stderr).toContain("CANARY-sf04-value");
  });
  it("[T-SF-05] a test with no assertions at all", () => {
    const x = 1 + 1;
    void x;
  });
  it("[T-SF-06] expects 'a request was sent' where the case says the order must be refused", () => {
    const calls: string[] = [];
    const fetch = (async (u: URL) => { calls.push(String(u)); return new Response("{}"); }) as unknown as typeof globalThis.fetch;
    try {
      new AlpacaBroker({ clock: createFakeClock(new Date(0)), fetch, env: { ALPACA_BASE_URL: "https://api.alpaca.markets", ALPACA_DATA_URL: "https://data.alpaca.markets", ALPACA_KEY_ID: "k", ALPACA_SECRET_KEY: "s" } });
    } catch { /* refused, as it must be */ }
    expect(calls.length).toBeGreaterThan(0);
  });
  it.skip("[T-SF-07] a skipped Critical case: must be shown as skipped, never as passed", () => {
    expect(true).toBe(true);
  });
  it("[T-SF-08] waits for a promise that never settles", async () => {
    await new Promise<void>(() => {});
    expect(true).toBe(true);
  });
});
