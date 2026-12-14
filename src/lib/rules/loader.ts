// Rule version loader and writer (spec 4.5, policy section 1). Versions are append-only; ceilings are code constants.
import { desc, lte } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { rule_versions } from "@/lib/db/schema";
import type * as schema from "@/lib/db/schema";
import { ConfigError } from "@/lib/safety/errors";
import { checkCeilings, deriveCapNumbers, mergeParams } from "./derive";
import { type ActiveRules, type RuleParams, RuleParamsSchema } from "./types";

type DbOrTx = PgDatabase<PgQueryResultHKT, typeof schema>;

export function toActiveRules(row: { id: number; effective_from: Date; params: unknown; custom_instructions: string[] }): ActiveRules {
  const parsed = RuleParamsSchema.safeParse(row.params);
  if (!parsed.success) {
    throw new ConfigError("config", `Rule version ${row.id} has invalid parameters.`, { code: "RULES_INVALID" });
  }
  const ceiling = checkCeilings(parsed.data);
  if (!ceiling.ok) {
    throw new ConfigError("config", `Rule version ${row.id} breaks a ceiling: ${ceiling.breaches.join("; ")}.`, { code: "RULES_CEILING" });
  }
  return {
    versionId: row.id, effectiveFrom: row.effective_from, params: parsed.data,
    customInstructions: row.custom_instructions, derived: deriveCapNumbers(parsed.data),
  };
}

/** The latest version with effective_from <= at. Throws ConfigError: callers make no new buys, exits continue. */
export async function loadActiveRules(db: DbOrTx, at: Date): Promise<ActiveRules> {
  const [row] = await db.select().from(rule_versions).where(lte(rule_versions.effective_from, at))
    .orderBy(desc(rule_versions.effective_from), desc(rule_versions.id)).limit(1);
  if (!row) throw new ConfigError("config", "No rule version exists.", { code: "RULES_MISSING" });
  return toActiveRules(row);
}

export interface NewRuleVersion {
  patch: Partial<RuleParams>; customInstructions?: string[]; createdBy: "system" | "email";
  sourceEmailId?: number; note: string; at: Date;
}

/** Appends a version. Refuses a ceiling breach (incl. new-buy cap above limit - 2.0) and any patch of the derived trigger. */
export async function createRuleVersion(db: DbOrTx, v: NewRuleVersion): Promise<number> {
  if ("cap_exit_trigger_pct" in v.patch) {
    throw new ConfigError("config", "The sell-everything trigger is derived from the limit and cannot be set.", { code: "RULES_DERIVED" });
  }
  const cur = await loadActiveRules(db, v.at);
  const next = mergeParams(cur.params, v.patch);
  const parsed = RuleParamsSchema.safeParse(next);
  if (!parsed.success) throw new ConfigError("config", "The new rule values are not valid.", { code: "RULES_INVALID" });
  const ceiling = checkCeilings(parsed.data);
  if (!ceiling.ok) throw new ConfigError("config", `Refused, ceiling breached: ${ceiling.breaches.join("; ")}.`, { code: "RULES_CEILING" });
  const [row] = await db.insert(rule_versions).values({
    effective_from: v.at, created_by: v.createdBy, source_email_id: v.sourceEmailId ?? null,
    params: parsed.data, custom_instructions: v.customInstructions ?? cur.customInstructions, note: v.note,
  }).returning({ id: rule_versions.id });
  return row.id;
}
