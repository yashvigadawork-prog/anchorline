// Cap protection (policy section 3, spec 8.4a). Pure. Position % = (held value + pending buy) / equity.
import type { ActiveRules } from "@/lib/rules/types";
import { atLeast, cents, MAX_DATA_AGE_MS, MAX_FUTURE_SKEW_MS } from "./money";

export type CapDecision =
  | { action: "stale" } // no decision from old numbers, no buys, admin alert
  | { action: "hold"; hardBreach: false }
  | { action: "sell"; reason: "cap_protection"; hardBreach: boolean; cancelPendingBuy: boolean };

/** position >= trigger (limit - 0.5) sells everything; position > limit is a hard breach (exactly the limit is not). */
export function evaluateCap(a: {
  heldValue: number; pendingBuyValue: number; equity: number; rules: ActiveRules; dataAgeMs: number;
}): CapDecision {
  if (!(a.dataAgeMs <= MAX_DATA_AGE_MS) || a.dataAgeMs < -MAX_FUTURE_SKEW_MS || !(a.equity > 0)) return { action: "stale" };
  const v = cents(a.heldValue) + cents(a.pendingBuyValue), E = cents(a.equity);
  const { capExitTriggerPct, capInForcePct } = a.rules.derived;
  if (!atLeast(v, E, capExitTriggerPct)) return { action: "hold", hardBreach: false };
  const breach = v * 10_000 > Math.round(capInForcePct * 100) * E;
  return { action: "sell", reason: "cap_protection", hardBreach: breach, cancelPendingBuy: a.pendingBuyValue > 0 };
}
