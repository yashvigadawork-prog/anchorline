// Idempotent seed (spec Parts 4.5, 9.2, 13.3). Safe to run twice: same rows afterwards.
import { eq, sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { SystemClock } from "@/lib/market/clock";
import type { Clock } from "@/lib/market/types";
import { STARTING_PARAMS, STARTING_RULE_NOTE } from "@/lib/rules/starting-params";
import * as schema from "./schema";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyDb = PgDatabase<PgQueryResultHKT, typeof schema> | PgDatabase<any, typeof schema>;

// Part 4.4 D10 / 13.3: sums to exactly 100.
export const FAMILY_SHARES = [14, 12, 11, 10, 9, 8, 7, 6, 5, 5, 4, 4, 3, 2] as const;

// Part 9.2 tier midpoints. The financial-analyst finalises tiers and values.
export const TIER_TRUST = { 1: 0.9, 2: 0.75, 3: 0.58, 4: 0.35 } as const;

type SourceSeed = { name: string; domain: string; tier: 1 | 2 | 3 | 4 | null };
export const SOURCE_SEEDS: readonly SourceSeed[] = [
  { name: "SEC EDGAR filings", domain: "sec.gov", tier: 1 },
  { name: "Business Wire (company press releases)", domain: "businesswire.com", tier: 1 },
  { name: "PR Newswire (company press releases)", domain: "prnewswire.com", tier: 1 },
  { name: "GlobeNewswire (company press releases)", domain: "globenewswire.com", tier: 1 },
  { name: "Reuters", domain: "reuters.com", tier: 2 },
  { name: "Associated Press", domain: "apnews.com", tier: 2 },
  { name: "CNBC", domain: "cnbc.com", tier: 2 },
  { name: "Benzinga", domain: "benzinga.com", tier: 3 },
  { name: "Yahoo Finance", domain: "finance.yahoo.com", tier: 3 },
  { name: "MarketWatch", domain: "marketwatch.com", tier: 3 },
  // Catch-all so any unlisted aggregator or small blog still maps to a tier 4 row (supporting only).
  { name: "Other aggregators and smaller blogs", domain: "unlisted", tier: 4 },
  // Excluded (never used). Anonymous blogs, newsletters and opinion pieces have no single domain.
  { name: "Reddit", domain: "reddit.com", tier: null },
  { name: "X", domain: "x.com", tier: null },
  { name: "StockTwits", domain: "stocktwits.com", tier: null },
];

export async function seed(db: AnyDb, clock: Clock = new SystemClock()): Promise<void> {
  const total = FAMILY_SHARES.reduce((a, b) => a + b, 0);
  if (FAMILY_SHARES.length !== 14 || total !== 100) {
    throw new Error(`Family shares must be 14 rows summing to 100 (got ${FAMILY_SHARES.length} rows, sum ${total}).`);
  }

  await (db as PgDatabase<PgQueryResultHKT, typeof schema>).transaction(async (tx) => {
    const existing = await tx
      .select({ id: schema.rule_versions.id })
      .from(schema.rule_versions)
      .where(eq(schema.rule_versions.note, STARTING_RULE_NOTE));
    if (existing.length === 0) {
      await tx.insert(schema.rule_versions).values({
        effective_from: clock.now(),
        created_by: "system",
        params: STARTING_PARAMS,
        custom_instructions: [],
        note: STARTING_RULE_NOTE,
      });
    }

    await tx
      .insert(schema.sources)
      .values(
        SOURCE_SEEDS.map((s) => {
          const trust = s.tier === null ? 0 : TIER_TRUST[s.tier]; // excluded: 0, below the 0.15 "ignored" line
          return {
            name: s.name,
            domain: s.domain,
            tier: s.tier,
            excluded: s.tier === null,
            paywalled: false,
            base_trust: trust,
            current_trust: trust,
          };
        }),
      )
      .onConflictDoNothing({ target: schema.sources.domain });

    await tx
      .insert(schema.families)
      .values(FAMILY_SHARES.map((share, i) => ({ label: `Family ${i + 1}`, share_pct: share, is_illustrative: true })))
      .onConflictDoNothing({ target: schema.families.label });

    // Assert again from the database, in case a row was edited before this run.
    const [{ sum, n }] = await tx
      .select({ sum: sql<number>`coalesce(sum(${schema.families.share_pct}), 0)::int`, n: sql<number>`count(*)::int` })
      .from(schema.families);
    if (n !== 14 || sum !== 100) throw new Error(`families table must hold 14 rows summing to 100 (found ${n}, sum ${sum}).`);
  });
}
