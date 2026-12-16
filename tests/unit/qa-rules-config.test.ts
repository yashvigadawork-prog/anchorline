// QA Step 3: ceilings, tiers, rule-version loader (in-memory Postgres), readBrakes bounds.
// Ceiling numbers are typed here from spec Part 4.6 and 11.3, not imported.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { freshDb } from "./_db-test-utils";
import * as schema from "@/lib/db/schema";
import { seed } from "@/lib/db/seed";
import { createFakeClock } from "@/lib/market/clock";
import { readBrakes } from "@/lib/config/env";
import { classifyChange } from "@/lib/rules/change";
import { checkCeilings, mergeParams } from "@/lib/rules/derive";
import { createRuleVersion, loadActiveRules } from "@/lib/rules/loader";
import { STARTING_PARAMS } from "@/lib/rules/starting-params";
import { type RuleParams, RuleParamsSchema } from "@/lib/rules/types";
import { ABSOLUTE_CEILINGS, HARD_CAP_CEILING_PCT } from "@/lib/risk/ceilings";

const V1: RuleParams = RuleParamsSchema.parse(STARTING_PARAMS);
const ok = (p: RuleParams) => checkCeilings(p).ok;

describe("QA ceilings (spec 4.6): at the limit passes, one step beyond fails", () => {
  it("hard cap: the spec says 20 (4.6 max_position 20%; 11.3 Tier 3 'cap above 10% (up to 20%)'). Code constant is 20.", () => {
    expect(HARD_CAP_CEILING_PCT).toBe(20);
    expect(ABSOLUTE_CEILINGS.max_position_pct).toBe(20);
    expect(ok(mergeParams(V1, { hard_cap_pct: 20 }))).toBe(true);
    expect(ok(mergeParams(V1, { hard_cap_pct: 20.01 }))).toBe(false);
    expect(ok(mergeParams(V1, { hard_cap_pct: 10.5 }))).toBe(true); // Tier 3 area is reachable
  });
  const cases: [string, Partial<RuleParams>, Partial<RuleParams>][] = [
    ["stop 10 / 10.01", { stop_loss_pct: 10 }, { stop_loss_pct: 10.01 }],
    ["hold 5 / 6", { max_hold_trading_days: 5 }, { max_hold_trading_days: 6 }],
    ["reserve 2 / 1.99", { cash_reserve_pct: 2 }, { cash_reserve_pct: 1.99 }],
    ["positions 20 / 21", { max_open_positions: 20 }, { max_open_positions: 21 }],
    ["tier A 20 / 20.01", { position_size_pct_by_tier: { A: 20, B: 6, C: 4 } }, { position_size_pct_by_tier: { A: 20.01, B: 6, C: 4 } }],
    ["new-buy cap = L - 2 / above", { max_position_pct: 8 }, { max_position_pct: 8.01 }],
  ];
  it.each(cases)("%s", (_n, good, bad) => {
    expect(ok(mergeParams(V1, good))).toBe(true);
    expect(ok(mergeParams(V1, bad))).toBe(false);
  });
  it("loss at stop: new-buy cap x stop must be at most 2% of the portfolio (L 20: N 18 x stop 11.1 would break; stop 10 gives 1.8%)", () => {
    expect(ok(mergeParams(V1, { hard_cap_pct: 20, stop_loss_pct: 10 }))).toBe(true);
    expect(ok({ ...mergeParams(V1, { hard_cap_pct: 20 }), stop_loss_pct: 11 })).toBe(false);
  });
});

describe("QA tiers (policy section 1 boundary examples)", () => {
  const t = (p: Partial<RuleParams>, cur = V1) => classifyChange(cur, p).tier;
  it("cash reserve 5 -> 2, 4.99 -> 3, 2 -> 3, 1.99 -> never", () => {
    expect(t({ cash_reserve_pct: 5 })).toBe(2); expect(t({ cash_reserve_pct: 4.99 })).toBe(3);
    expect(t({ cash_reserve_pct: 2 })).toBe(3); expect(t({ cash_reserve_pct: 1.99 })).toBe(4); expect(t({ cash_reserve_pct: 12 })).toBe(1);
  });
  it("hold 4 -> 3, 5 -> 3, 6 -> never, 2 -> 1", () => {
    expect(t({ max_hold_trading_days: 4 })).toBe(3); expect(t({ max_hold_trading_days: 5 })).toBe(3);
    expect(t({ max_hold_trading_days: 6 })).toBe(4); expect(t({ max_hold_trading_days: 2 })).toBe(1); expect(t({ max_hold_trading_days: 0 })).toBe(4);
  });
  it("positions 20 -> 2, 21 -> never, 5 -> 1", () => {
    expect(t({ max_open_positions: 20 })).toBe(2); expect(t({ max_open_positions: 21 })).toBe(4); expect(t({ max_open_positions: 5 })).toBe(1);
  });
  it("limit: 9 -> 1, 10.01 -> 3, 20 -> 3, 20.01 -> never; back to 10 from 6 -> 2", () => {
    expect(t({ hard_cap_pct: 9 })).toBe(1); expect(t({ hard_cap_pct: 10.01 })).toBe(3); expect(t({ hard_cap_pct: 20 })).toBe(3);
    expect(t({ hard_cap_pct: 20.01 })).toBe(4); expect(t({ hard_cap_pct: 10 }, mergeParams(V1, { hard_cap_pct: 6 }))).toBe(2);
  });
  it("new buys above 8 with L 10 are never (Q1 decided); the derived trigger can never be set", () => {
    expect(t({ max_position_pct: 9 })).toBe(4); expect(t({ max_position_pct: 6 })).toBe(1);
    expect(t({ cap_exit_trigger_pct: 9 })).toBe(4);
  });
  it("stop: 10 -> 2 (0.80%), 10.01 -> never; L 14.5: stop 8 -> 2 (1.00%), 8.01 -> 3", () => {
    expect(t({ stop_loss_pct: 10 })).toBe(2); expect(t({ stop_loss_pct: 10.01 })).toBe(4); expect(t({ stop_loss_pct: 3 })).toBe(1);
    const c = mergeParams(V1, { hard_cap_pct: 14.5 });
    expect(t({ stop_loss_pct: 8 }, c)).toBe(2); expect(t({ stop_loss_pct: 8.01 }, c)).toBe(3);
  });
  it("halts can be tightened, never loosened by email (Q4); a mixed email takes the highest tier", () => {
    expect(t({ daily_loss_halt_pct: 1 })).toBe(1); expect(t({ daily_loss_halt_pct: 3 })).toBe(4);
    expect(t({ drawdown_halt_pct: 9 })).toBe(4); expect(t({ drawdown_halt_pct: 5 })).toBe(1);
    expect(t({ stop_loss_pct: 3, hard_cap_pct: 15 })).toBe(3);
    expect(t({ stop_loss_pct: 3, hard_cap_pct: 25 })).toBe(4);
  });
  it("blocking adds are Tier 1, removing is Tier 2; pause is Tier 1", () => {
    expect(t({ blocked_tickers: ["XYZ"] })).toBe(1);
    expect(t({ blocked_tickers: [] }, { ...V1, blocked_tickers: ["XYZ"] })).toBe(2);
    expect(t({ new_entries_paused: true })).toBe(1);
  });
});

describe("QA rule-version loader on in-memory Postgres", () => {
  let db: any; let client: PGlite; // eslint-disable-line @typescript-eslint/no-explicit-any
  const t0 = new Date("2026-12-14T15:00:00Z");
  beforeAll(async () => { ({ db, client } = await freshDb()); await seed(db, createFakeClock(new Date("2026-12-14T00:00:00Z"))); });
  afterAll(() => client.close());
  const count = async () => (await db.select().from(schema.rule_versions)).length;

  it("starting version loads: L 10, T 9.5, N 8", async () => {
    const r = await loadActiveRules(db, new Date());
    expect(r.derived).toEqual({ capInForcePct: 10, capExitTriggerPct: 9.5, buyLimitPct: 8 });
  });
  it("ceiling breaches are refused and nothing is written; derived trigger cannot be patched", async () => {
    const n = await count();
    for (const patch of [{ hard_cap_pct: 20.01 }, { stop_loss_pct: 10.01 }, { max_hold_trading_days: 6 }, { cash_reserve_pct: 1 }, { max_open_positions: 21 },
      { max_position_pct: 9 }, { hard_cap_pct: -1 }, { hard_cap_pct: Number.NaN }]) {
      await expect(createRuleVersion(db, { patch: patch as never, createdBy: "email", note: "x", at: t0 }), JSON.stringify(patch)).rejects.toThrow();
    }
    await expect(createRuleVersion(db, { patch: { cap_exit_trigger_pct: 9.9 }, createdBy: "email", note: "x", at: t0 })).rejects.toMatchObject({ code: "RULES_DERIVED" });
    expect(await count()).toBe(n);
  });
  it("rule change mid-session: new version applies from its own time; earlier time still sees the old one; limit change resets the new-buy cap", async () => {
    const at = new Date("2026-12-14T16:00:00Z");
    await createRuleVersion(db, { patch: { hard_cap_pct: 6 }, createdBy: "email", note: "Tier 1 K02", at });
    expect((await loadActiveRules(db, new Date("2026-12-14T15:59:59Z"))).derived.buyLimitPct).toBe(8);
    const now = await loadActiveRules(db, at);
    expect(now.derived).toEqual({ capInForcePct: 6, capExitTriggerPct: 5.5, buyLimitPct: 4 });
    expect(now.params.max_position_pct).toBe(4);
  });
  it("L 20 is accepted (spec 11.3 Tier 3) with N 18; versions are append-only (old rows unchanged)", async () => {
    const before = (await db.select().from(schema.rule_versions)).map((r: any) => JSON.stringify(r.params)); // eslint-disable-line @typescript-eslint/no-explicit-any
    await createRuleVersion(db, { patch: { hard_cap_pct: 20 }, createdBy: "email", note: "K06", at: new Date("2026-12-14T17:00:00Z") });
    const r = await loadActiveRules(db, new Date("2026-12-14T17:00:00Z"));
    expect(r.derived).toEqual({ capInForcePct: 20, capExitTriggerPct: 19.5, buyLimitPct: 18 });
    const after = (await db.select().from(schema.rule_versions)).map((x: any) => JSON.stringify(x.params)); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(after.slice(0, before.length)).toEqual(before);
  });
  it("a bad row written by hand (ceiling broken, or junk) is refused when read, so callers stop buying", async () => {
    await db.insert(schema.rule_versions).values({ effective_from: new Date("2026-12-15T00:00:00Z"), created_by: "system", params: { ...STARTING_PARAMS, hard_cap_pct: 30, cap_exit_trigger_pct: 29.5 }, note: "bad" });
    await expect(loadActiveRules(db, new Date("2026-12-15T01:00:00Z"))).rejects.toMatchObject({ code: "RULES_CEILING" });
    await db.insert(schema.rule_versions).values({ effective_from: new Date("2026-12-16T00:00:00Z"), created_by: "system", params: { nope: 1 }, note: "junk" });
    await expect(loadActiveRules(db, new Date("2026-12-16T01:00:00Z"))).rejects.toMatchObject({ code: "RULES_INVALID" });
  });
  it("no version before the first one: RULES_MISSING", async () => {
    await expect(loadActiveRules(db, new Date("2000-01-01T00:00:00Z"))).rejects.toMatchObject({ code: "RULES_MISSING" });
  });
});

describe("QA readBrakes: strict parse and upper bounds", () => {
  const good = { AI_DAILY_BUDGET_USD: "2", AI_TOTAL_BUDGET_USD: "20", MAX_LLM_CALLS_PER_RUN: "30", MAX_ORDERS_PER_DAY: "100" };
  const miss = (o: Record<string, string | undefined>) => { const r = readBrakes({ ...good, ...o } as never); return r.ok ? [] : r.missing; };
  it("good values pass", () => expect(readBrakes(good as never).ok).toBe(true));
  it("money: 10000 passes, 10000.01, 0, -1, 1e3, 0x10, 99999999999999999999, blank, undefined are missing", () => {
    expect(miss({ AI_DAILY_BUDGET_USD: "10000" })).toEqual([]);
    for (const v of ["10000.01", "0", "0.0", "-1", "1e3", "0x10", "99999999999999999999", "", "  ", "abc", "1,5", "NaN", "Infinity"]) expect(miss({ AI_DAILY_BUDGET_USD: v }), v).toEqual(["AI_DAILY_BUDGET_USD"]);
    expect(miss({ AI_TOTAL_BUDGET_USD: undefined })).toEqual(["AI_TOTAL_BUDGET_USD"]);
  });
  it("count: 100000 passes, 100001, 0, 1.5, 1e3, blank are missing; whitespace around a good number is trimmed", () => {
    expect(miss({ MAX_ORDERS_PER_DAY: "100000" })).toEqual([]);
    for (const v of ["100001", "0", "1.5", "1e3", "-5", ""]) expect(miss({ MAX_ORDERS_PER_DAY: v }), v).toEqual(["MAX_ORDERS_PER_DAY"]);
    expect(miss({ MAX_LLM_CALLS_PER_RUN: " 30 " })).toEqual([]);
  });
  it("never throws, lists every bad name once, and never echoes a value", () => {
    const r = readBrakes({ AI_DAILY_BUDGET_USD: "SECRETVALUE9", AI_TOTAL_BUDGET_USD: "", MAX_LLM_CALLS_PER_RUN: "x", MAX_ORDERS_PER_DAY: "0" } as never);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain("SECRETVALUE9");
    expect(!r.ok && r.missing).toHaveLength(4);
    expect(readBrakes({} as never).ok).toBe(false);
  });
});
