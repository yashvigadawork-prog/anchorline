// Publisher trust lookup from the `sources` table (spec Part 9.2, 9.5 item 5).
// An unknown domain maps to the tier 4 catch-all row (domain "unlisted"). Excluded domains are never used.
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "@/lib/db/schema";
import { domainOf } from "./text";

export type NewsDb = PgDatabase<PgQueryResultHKT, typeof schema>;
export type SourceRow = typeof schema.sources.$inferSelect;

export const CATCH_ALL_DOMAIN = "unlisted";
/** Below this a source cannot be the primary source; below IGNORE_BELOW it is not used at all (9.5 item 5). */
export const PRIMARY_MIN_TRUST = 0.3;
export const IGNORE_BELOW = 0.15;

export const loadSources = (db: NewsDb): Promise<SourceRow[]> => db.select().from(schema.sources);

/**
 * The `sources` row for a URL: exact domain, else the closest parent domain ("news.cnbc.com" -> "cnbc.com"),
 * else the catch-all. Returns null for excluded sources and for URLs without a host.
 */
export function resolveSource(url: string, rows: readonly SourceRow[]): SourceRow | null {
  const host = domainOf(url);
  if (!host) return null;
  const byDomain = new Map(rows.map((r) => [r.domain.toLowerCase(), r]));
  const parts = host.split(".");
  for (let i = 0; i < parts.length - 1; i++) {
    const hit = byDomain.get(parts.slice(i).join("."));
    if (hit) return hit.excluded ? null : hit;
  }
  const catchAll = byDomain.get(CATCH_ALL_DOMAIN);
  return catchAll && !catchAll.excluded ? catchAll : null;
}

export type SourceRole = "primary" | "supporting" | "ignored";

/** What a source may be used for, from its current trust (9.5 item 5) and paywall flag (9.2). */
export function roleFor(row: SourceRow): SourceRole {
  if (row.excluded || row.current_trust < IGNORE_BELOW) return "ignored";
  if (row.current_trust < PRIMARY_MIN_TRUST || row.tier === 4) return "supporting"; // tier 4: supporting only (9.2)
  return "primary";
}
