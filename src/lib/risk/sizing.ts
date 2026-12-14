// Position sizing (policy section 2). The AI picks only the tier; code does the rest.
import type { ActiveRules } from "@/lib/rules/types";
import { cents } from "./money";

export const TRUST_FULL_SIZE = 0.8; // trust at or above this gets the full tier size

/** Percent of equity for one buy: tier % x min(1, trust / 0.80), never above the new-buy cap. */
export function sizePct(tier: "A" | "B" | "C", trust: number, rules: ActiveRules): number {
  const scale = Math.min(1, Math.max(0, trust) / TRUST_FULL_SIZE);
  return Math.min(rules.params.position_size_pct_by_tier[tier] * scale, rules.derived.buyLimitPct);
}

/** Whole shares, rounded down. Cash-based inputs only (equity, never buying power). `plannedQty` caps the result. */
export function sizeQty(a: { tier: "A" | "B" | "C"; trust: number; equity: number; price: number; rules: ActiveRules; plannedQty?: number }): number {
  const priceC = cents(a.price);
  if (!(priceC > 0) || !(a.equity > 0)) return 0;
  const targetC = (cents(a.equity) * sizePct(a.tier, a.trust, a.rules)) / 100;
  const qty = Math.max(0, Math.floor(targetC / priceC + 1e-9));
  return a.plannedQty === undefined ? qty : Math.min(qty, Math.max(0, a.plannedQty));
}
