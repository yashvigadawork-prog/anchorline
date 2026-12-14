// Derived cap numbers, ceilings and patch merging (policy sections 1 and 3). Pure.
import { ABSOLUTE_CEILINGS, HARD_CAP_CEILING_PCT } from "@/lib/risk/ceilings";
import type { ActiveRules, RuleParams } from "./types";

const r6 = (x: number) => Math.round(x * 1e6) / 1e6;

/** T = L - 0.5; new-buy cap N = min(stored cap, L - 2.0), never below 0 (policy 3, K02, K07). */
export function deriveCapNumbers(p: RuleParams): ActiveRules["derived"] {
  return {
    capInForcePct: p.hard_cap_pct,
    capExitTriggerPct: r6(p.hard_cap_pct - 0.5),
    buyLimitPct: Math.max(0, r6(Math.min(p.max_position_pct, p.hard_cap_pct - 2))),
  };
}

/**
 * Patch merge. The stored trigger is always derived, never taken from a patch (decision D). A change of the limit
 * without an explicit new-buy cap moves the cap to limit - 2.0 (K02, K03, K05, K06, K07 all show N = L - 2.0).
 */
export function mergeParams(current: RuleParams, patch: Partial<RuleParams>): RuleParams {
  const merged = { ...current, ...patch };
  if (patch.hard_cap_pct !== undefined && patch.max_position_pct === undefined) {
    merged.max_position_pct = Math.max(0, r6(merged.hard_cap_pct - 2));
  }
  return { ...merged, cap_exit_trigger_pct: r6(merged.hard_cap_pct - 0.5) };
}

export type CeilingResult = { ok: true } | { ok: false; breaches: string[] };

/** Part 4.6 ceilings plus the derived-number invariants. Ceilings are code constants, never read from the database. */
export function checkCeilings(p: RuleParams): CeilingResult {
  const c = ABSOLUTE_CEILINGS;
  const d = deriveCapNumbers(p);
  const b: string[] = [];
  if (p.hard_cap_pct > HARD_CAP_CEILING_PCT) b.push(`hard_cap_pct ${p.hard_cap_pct} above ${HARD_CAP_CEILING_PCT}`);
  if (p.max_position_pct > Math.max(0, p.hard_cap_pct - 2)) b.push("max_position_pct above hard_cap_pct - 2.0");
  if (p.max_position_pct > c.max_position_pct) b.push(`max_position_pct above ${c.max_position_pct}`);
  if (p.stop_loss_pct > c.max_stop_loss_pct) b.push(`stop_loss_pct above ${c.max_stop_loss_pct}`);
  if (d.buyLimitPct * p.stop_loss_pct > c.max_loss_at_stop_pct * 100) b.push(`loss at stop above ${c.max_loss_at_stop_pct}% of the portfolio`);
  if (p.max_hold_trading_days > c.max_hold_trading_days) b.push(`max_hold_trading_days above ${c.max_hold_trading_days}`);
  if (p.cash_reserve_pct < c.min_cash_reserve_pct) b.push(`cash_reserve_pct below ${c.min_cash_reserve_pct}`);
  if (p.max_open_positions > c.max_open_positions) b.push(`max_open_positions above ${c.max_open_positions}`);
  for (const t of ["A", "B", "C"] as const) {
    if (p.position_size_pct_by_tier[t] > c.max_position_pct) b.push(`tier ${t} size above ${c.max_position_pct}`);
  }
  return b.length === 0 ? { ok: true } : { ok: false, breaches: b };
}
