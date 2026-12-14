// Written by backend, to be reviewed.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { ABSOLUTE_CEILINGS } from "@/lib/risk/ceilings";
import { FAMILY_SHARES, seed } from "@/lib/db/seed";
import { STARTING_PARAMS } from "@/lib/rules/starting-params";
import { freshDb } from "./_db-test-utils";

let client: PGlite;
let db: Awaited<ReturnType<typeof freshDb>>["db"];
beforeAll(async () => {
  ({ client, db } = await freshDb());
});
afterAll(() => client.close());

const counts = async () => {
  const q = async (t: string) => Number((await client.query<{ n: number }>(`select count(*)::int n from ${t}`)).rows[0].n);
  return { rules: await q("rule_versions"), sources: await q("sources"), families: await q("families") };
};

describe("seed", () => {
  it("is idempotent: running twice leaves the same rows", async () => {
    await seed(db);
    const first = await counts();
    await seed(db);
    expect(await counts()).toEqual(first);
    expect(first.rules).toBe(1);
    expect(first.families).toBe(14);
  });

  it("families: Family 1 to 14, shares as in Part 13.3, sum exactly 100, illustrative", async () => {
    const r = await client.query<{ label: string; share_pct: number; is_illustrative: boolean }>(
      "select label, share_pct, is_illustrative from families order by id",
    );
    expect(r.rows.map((x) => x.label)).toEqual(Array.from({ length: 14 }, (_, i) => `Family ${i + 1}`));
    expect(r.rows.map((x) => x.share_pct)).toEqual([14, 12, 11, 10, 9, 8, 7, 6, 5, 5, 4, 4, 3, 2]);
    expect(r.rows.reduce((a, x) => a + x.share_pct, 0)).toBe(100);
    expect(r.rows.every((x) => x.is_illustrative)).toBe(true);
    expect(FAMILY_SHARES.reduce((a, b) => a + b, 0)).toBe(100);
  });

  it("first rule version carries the Part 4.5 parameters exactly", async () => {
    const r = await client.query<{ params: Record<string, unknown>; created_by: string }>("select params, created_by from rule_versions");
    expect(r.rows[0].created_by).toBe("system");
    expect(r.rows[0].params).toEqual({ ...STARTING_PARAMS });
    expect(r.rows[0].params).toMatchObject({
      max_position_pct: 8, hard_cap_pct: 10, cap_exit_trigger_pct: 9.5,
      position_size_pct_by_tier: { A: 8, B: 6, C: 4 }, cash_reserve_pct: 10, max_open_positions: 10,
      max_hold_trading_days: 3, stop_loss_pct: 4, take_profit_pct: 6, max_sector_pct: 30,
      daily_loss_halt_pct: 2, drawdown_halt_pct: 8, min_price_usd: 5, min_avg_dollar_volume_usd: 20_000_000,
      min_trade_size_usd: 1000, skip_if_above_decision_price_pct: 3, target_completed_trades: 20, min_quality_score: null,
    });
  });

  it("starting rule version sits inside the Part 4.6 ceilings", () => {
    expect(ABSOLUTE_CEILINGS).toEqual({
      max_position_pct: 20, max_loss_at_stop_pct: 2, max_stop_loss_pct: 10,
      max_hold_trading_days: 5, min_cash_reserve_pct: 2, max_open_positions: 20,
    });
    expect(STARTING_PARAMS.hard_cap_pct).toBeLessThanOrEqual(ABSOLUTE_CEILINGS.max_position_pct);
    expect(STARTING_PARAMS.stop_loss_pct).toBeLessThanOrEqual(ABSOLUTE_CEILINGS.max_stop_loss_pct);
    expect(STARTING_PARAMS.stop_loss_pct * STARTING_PARAMS.max_position_pct / 100).toBeLessThanOrEqual(ABSOLUTE_CEILINGS.max_loss_at_stop_pct);
    expect(STARTING_PARAMS.max_hold_trading_days).toBeLessThanOrEqual(ABSOLUTE_CEILINGS.max_hold_trading_days);
    expect(STARTING_PARAMS.cash_reserve_pct).toBeGreaterThanOrEqual(ABSOLUTE_CEILINGS.min_cash_reserve_pct);
    expect(STARTING_PARAMS.max_open_positions).toBeLessThanOrEqual(ABSOLUTE_CEILINGS.max_open_positions);
  });

  it("sources: tier midpoints, excluded marked, paywalled false", async () => {
    const r = await client.query<{ domain: string; tier: number | null; excluded: boolean; base_trust: number; current_trust: number; paywalled: boolean }>(
      "select domain, tier, excluded, base_trust, current_trust, paywalled from sources",
    );
    const by = Object.fromEntries(r.rows.map((x) => [x.domain, x]));
    expect(by["sec.gov"]).toMatchObject({ tier: 1, base_trust: 0.9, current_trust: 0.9 });
    expect(by["reuters.com"]).toMatchObject({ tier: 2, base_trust: 0.75 });
    expect(by["benzinga.com"]).toMatchObject({ tier: 3, base_trust: 0.58 });
    expect(by["unlisted"]).toMatchObject({ tier: 4, base_trust: 0.35 });
    for (const d of ["reddit.com", "x.com", "stocktwits.com"]) expect(by[d]).toMatchObject({ tier: null, excluded: true });
    expect(r.rows.every((x) => x.paywalled === false)).toBe(true);
  });
});
