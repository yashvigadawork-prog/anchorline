// Tier of a rule change (policy section 1 table, spec 11.3). Code decides; a mixed email is split by field and the
// highest tier wins. 4 = never allowed. Pure.
import { ABSOLUTE_CEILINGS, HARD_CAP_CEILING_PCT, HARD_CAP_TIER2_MAX_PCT } from "@/lib/risk/ceilings";
import { deriveCapNumbers, mergeParams } from "./derive";
import type { RuleParams } from "./types";

export type ChangeTier = 1 | 2 | 3 | 4;
export interface FieldTier { field: string; tier: ChangeTier; why: string }
export interface ChangeVerdict { tier: ChangeTier; fields: FieldTier[] }

// Q5 proposal: tighten = Tier 1, loosen = Tier 2; halts can never be loosened by email (Q4).
const SAFER_WHEN_LOWER = ["max_sector_pct", "skip_if_above_decision_price_pct"] as const;
const SAFER_WHEN_HIGHER = ["min_price_usd", "min_avg_dollar_volume_usd", "min_trade_size_usd", "min_quality_score"] as const;
const HALTS = ["daily_loss_halt_pct", "drawdown_halt_pct"] as const;

const f = (field: string, tier: ChangeTier, why: string): FieldTier => ({ field, tier, why });
const dir = (field: string, from: number, to: number, saferWhenLower: boolean): FieldTier =>
  (to < from) === saferWhenLower ? f(field, 1, "tighter") : f(field, 2, "looser");

function listChange(field: string, from: string[], to: string[]): FieldTier {
  const norm = (a: string[]) => new Set(a.map((s) => s.toUpperCase()));
  const a = norm(from);
  const removed = [...a].some((x) => !norm(to).has(x));
  return removed ? f(field, 2, "entry removed") : f(field, 1, "entry added");
}

export function classifyChange(cur: RuleParams, patch: Partial<RuleParams>): ChangeVerdict {
  const out: FieldTier[] = [];
  const next = mergeParams(cur, patch);
  const changed = <K extends keyof RuleParams>(k: K): k is K => k in patch && JSON.stringify(patch[k]) !== JSON.stringify(cur[k]);
  const c = ABSOLUTE_CEILINGS;

  if (changed("cap_exit_trigger_pct")) out.push(f("cap_exit_trigger_pct", 4, "derived from the limit, cannot be set"));
  if (changed("hard_cap_pct")) {
    const to = next.hard_cap_pct;
    out.push(to < cur.hard_cap_pct ? f("hard_cap_pct", 1, "lower")
      : to <= HARD_CAP_TIER2_MAX_PCT ? f("hard_cap_pct", 2, "raise up to 10")
      : to <= HARD_CAP_CEILING_PCT ? f("hard_cap_pct", 3, "above 10")
      : f("hard_cap_pct", 4, "above the ceiling"));
  }
  if (changed("max_position_pct")) {
    const to = next.max_position_pct;
    out.push(to <= cur.max_position_pct ? f("max_position_pct", 1, "lower")
      : to <= Math.max(0, next.hard_cap_pct - 2) ? f("max_position_pct", 2, "raise within limit - 2.0")
      : f("max_position_pct", 4, "above limit - 2.0: raise the limit instead (Q1)"));
  }
  if (changed("position_size_pct_by_tier")) {
    for (const t of ["A", "B", "C"] as const) {
      const from = cur.position_size_pct_by_tier[t], to = next.position_size_pct_by_tier[t];
      if (to !== from) out.push(to > c.max_position_pct ? f(`tier_${t}`, 4, "above ceiling") : dir(`tier_${t}`, from, to, true));
    }
  }
  if (changed("cash_reserve_pct")) {
    const to = next.cash_reserve_pct;
    out.push(to >= cur.cash_reserve_pct ? f("cash_reserve_pct", 1, "raise")
      : to >= 5 ? f("cash_reserve_pct", 2, "lower to 5 or more")
      : to >= c.min_cash_reserve_pct ? f("cash_reserve_pct", 3, "below 5")
      : f("cash_reserve_pct", 4, "below the ceiling"));
  }
  if (changed("max_open_positions")) {
    const to = next.max_open_positions;
    out.push(to < 1 || to > c.max_open_positions ? f("max_open_positions", 4, "out of range")
      : to < cur.max_open_positions ? f("max_open_positions", 1, "lower") : f("max_open_positions", 2, "raise"));
  }
  if (changed("max_hold_trading_days")) {
    const to = next.max_hold_trading_days;
    out.push(to < 1 || to > c.max_hold_trading_days ? f("max_hold_trading_days", 4, "out of range")
      : to < cur.max_hold_trading_days ? f("max_hold_trading_days", 1, "lower")
      : to <= 3 ? f("max_hold_trading_days", 2, "raise up to 3") : f("max_hold_trading_days", 3, "4 or 5 days"));
  }
  if (changed("stop_loss_pct") || changed("max_position_pct") || changed("hard_cap_pct")) {
    const stop = next.stop_loss_pct;
    const product = deriveCapNumbers(next).buyLimitPct * stop; // percent points squared: 100 = 1.00% of the portfolio
    const base: ChangeTier = changed("stop_loss_pct") ? (stop < cur.stop_loss_pct ? 1 : 2) : 1;
    const tier: ChangeTier = stop > c.max_stop_loss_pct || product > c.max_loss_at_stop_pct * 100 ? 4
      : product > 100 ? 3 : base;
    if (changed("stop_loss_pct") || tier > 1) out.push(f("stop_loss_pct", tier, `loss at stop ${(product / 100).toFixed(5)}% of the portfolio`));
  }
  for (const k of SAFER_WHEN_LOWER) if (changed(k)) out.push(dir(k, cur[k], next[k], true));
  for (const k of SAFER_WHEN_HIGHER) {
    if (changed(k)) out.push(dir(k, cur[k] ?? 0, next[k] ?? 0, false));
  }
  for (const k of HALTS) if (changed(k)) out.push(next[k] < cur[k] ? f(k, 1, "tighter") : f(k, 4, "halts are never loosened by email (Q4)"));
  if (changed("take_profit_pct")) out.push(next.take_profit_pct > 0 ? f("take_profit_pct", 1, "any value above 0") : f("take_profit_pct", 4, "must be above 0"));
  if (changed("target_completed_trades")) out.push(f("target_completed_trades", 1, "soft goal"));
  if (changed("blocked_tickers")) out.push(listChange("blocked_tickers", cur.blocked_tickers, next.blocked_tickers));
  if (changed("blocked_sectors")) out.push(listChange("blocked_sectors", cur.blocked_sectors, next.blocked_sectors));
  if (changed("new_entries_paused")) out.push(f("new_entries_paused", 1, "pause or cancel own pause (halts stay, Q4)"));

  return { tier: out.reduce<ChangeTier>((m, x) => (x.tier > m ? x.tier : m), 1), fields: out };
}
