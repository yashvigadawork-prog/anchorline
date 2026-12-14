// Policy 8.3: the quality-score floor is 45. Rule v1 has null (spec 4.5 lists no value), so a system rule version sets it once.
import type { Db } from "@/lib/db/client";
import { createRuleVersion, loadActiveRules } from "./loader";

export const QUALITY_FLOOR = 45;

/** Idempotent: does nothing when the floor is already set. Returns the new version id, or null. */
export async function ensureQualityFloor(db: Db, at: Date): Promise<number | null> {
  const cur = await loadActiveRules(db, at);
  if (cur.params.min_quality_score !== null) return null;
  return createRuleVersion(db, { patch: { min_quality_score: QUALITY_FLOOR }, createdBy: "system", note: "Quality-score floor 45 (TRADING_POLICY 8.3). Same as the code default.", at });
}
