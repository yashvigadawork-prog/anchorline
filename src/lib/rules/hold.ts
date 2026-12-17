// Yashvi approved (18 Dec 2026): hold at most 2 trading days so slots free up sooner. Stricter than H3 (3 days).
import type { Db } from "@/lib/db/client";
import { createRuleVersion, loadActiveRules } from "./loader";

export const MAX_HOLD_DAYS = 2;

/** Idempotent: does nothing when the limit is already 2. Returns the new version id, or null. */
export async function ensureHoldDays(db: Db, at: Date): Promise<number | null> {
  const cur = await loadActiveRules(db, at);
  if (cur.params.max_hold_trading_days === MAX_HOLD_DAYS) return null;
  return createRuleVersion(db, { patch: { max_hold_trading_days: MAX_HOLD_DAYS }, createdBy: "system", note: "Max hold 2 trading days (approved by Yashvi 18 Dec 2026; stricter than the 3-day rule H3).", at });
}
