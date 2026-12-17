// Dashboard queries against in-memory Postgres, running as the real read-only role.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { seed } from "@/lib/db/seed";
import * as s from "@/lib/db/schema";
import { SECTIONS } from "@/lib/dashboard/sections";
import { csvCell, ist, money, signedMoney, signedPct } from "@/lib/dashboard/format";
import { computeStatus, isStale } from "@/lib/dashboard/metrics";
import { riskChecks, type RoDb } from "@/lib/dashboard/queries";
import { freshDb } from "./_db-test-utils";

let client: PGlite, db: RoDb;
beforeAll(async () => {
  const f = await freshDb();
  client = f.client;
  await seed(f.db);
  const t0 = new Date("2026-12-14T15:00:00Z"), t1 = new Date("2026-12-15T15:00:00Z");
  await f.db.insert(s.portfolio_snapshots).values([
    { taken_at: t0, equity: 100000, cash: 100000, positions_value: 0, positions: [], spy_price: 600 },
    { taken_at: t1, equity: 101000, cash: 93000, positions_value: 8000, positions: [{ symbol: "ACME", qty: 10, marketValue: 8000 }], spy_price: 603 },
  ]);
  await f.db.insert(s.brake_events).values([{ brake: "auditor" }, { brake: "halt" }, { brake: "other", reset_at: t1 }]);
  await client.query("insert into emails (direction, message_id, category, verification, from_addr, body) values ('inbound','m1','question','verified','k@x.com','PRIVATE BODY')");
  await client.query("insert into emails (direction, message_id, category, verification, from_domain, received_at) values ('inbound','m2','other_sender','other_sender','shop.test','2026-12-14T10:00:00Z'), ('inbound','m3','rule_change','verified','old.test','2026-12-09T13:00:00Z')");
  await client.exec(readFileSync("src/lib/db/readonly-role.sql", "utf8"));
  await client.exec("set role anchorline_readonly");
  db = f.db as unknown as RoDb;
});
afterAll(() => client.close());

describe("sections as the read-only role", () => {
  it("outcome: return, versus SPY, auditor and brakes", async () => {
    const o = await SECTIONS.outcome(db);
    expect(o.head.returnPct).toBeCloseTo(1, 5);
    expect(o.head.vsSpy).toBeCloseTo(0.5, 5); // 1.0% minus SPY's 0.5%
    expect(o.head.largestPct).toBeCloseTo((8000 / 101000) * 100, 5);
    expect(o.auditor).toBe(1);
    expect(o.active).toBe(2); // auditor and halt have no reset time
    expect(o.aiAvailable).toBe(true); // llm_calls cost columns are granted (readonly-role.sql, 13 Dec)
  });
  it("runs every other section without a permission error", async () => {
    for (const k of ["header", "equity", "trades", "today", "stories", "performance", "positions", "skipped", "blocked", "cycles", "costs", "trust", "rules", "emails", "pending", "jobs", "families", "overview"] as const) {
      await expect(SECTIONS[k](db), k).resolves.toBeDefined();
    }
  });
  it("family: share of value, null for an unknown family", async () => {
    const f = await SECTIONS.family(db, 1);
    expect(f?.value).toBeCloseTo(101000 * 0.14, 5);
    expect(f?.holdings[0].dollars).toBeCloseTo(8000 * 0.14, 5);
    expect(await SECTIONS.family(db, 15)).toBeNull();
  });
  it("email log has domain and category only", async () => {
    const rows = await SECTIONS.emails(db);
    expect(JSON.stringify(rows)).not.toMatch(/PRIVATE BODY|k@x\.com/);
    expect(JSON.stringify(rows)).not.toMatch(/shop\.test|old\.test/); // other senders and pre-setup test rows stay off the public page
  });
});

describe("formats and rules", () => {
  it("money, signs and IST", () => {
    expect(money(1234.5)).toBe("$1,234.50");
    expect(signedMoney(123.45)).toBe("+$123.45 ▲");
    expect(signedMoney(-5)).toBe("-$5.00 ▼");
    expect(signedMoney(0)).toBe("$0.00 -");
    expect(signedPct(1.24)).toBe("+1.2%");
    expect(ist("2026-12-14T13:30:00Z")).toBe("14 Dec 2026, 7:00 pm IST");
  });
  it("csv cells cannot run as spreadsheet formulas", () => {
    expect(csvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell(-1.5)).toBe("-1.5");
  });
  it("stale: 20 minutes in market hours, 26 hours outside", () => {
    const open = new Date("2026-12-14T16:00:00Z"); // 11:00 ET Monday
    expect(isStale(new Date(open.getTime() - 25 * 60_000), open)).toBe(true);
    expect(isStale(new Date(open.getTime() - 10 * 60_000), open)).toBe(false);
    const closed = new Date("2026-12-14T03:00:00Z");
    expect(isStale(new Date(closed.getTime() - 20 * 3_600_000), closed)).toBe(false);
    expect(isStale(new Date(closed.getTime() - 27 * 3_600_000), closed)).toBe(true);
  });
  it("market-closed note names the US date, not the IST date", () => {
    const last = new Date("2026-12-16T20:45:00Z"); // 3:45 pm Wednesday in New York, already 17 Dec in IST
    const note = computeStatus([{ at: last } as never], [], new Date("2026-12-17T02:42:00Z")).marketNote;
    expect(note).toBe("US market closed. Showing the last US trading day, 16 Dec 2026.");
  });
  it("risk checks read arrays and objects", () => {
    expect(riskChecks({ a: { passed: true }, b: true })).toEqual(["a: passed", "b: passed"]);
    expect(riskChecks(["x"])).toEqual(["x"]);
    expect(riskChecks(null)).toEqual([]);
  });
});
