// Adverse-news rule (TRADING_POLICY section 5, ARCHITECTURE E5): code only, never the AI. A held ticker has adverse news when a
// confirmed bearish event with materiality >= 4 was extracted AFTER we bought and its source trust is >= 0.30.
import { and, eq, gt, inArray } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { events, news_items, sources } from "@/lib/db/schema";

export const ADVERSE_MIN_MATERIALITY = 4;
export const ADVERSE_MIN_TRUST = 0.3;

export async function adverseNewsTickers(db: Db, held: { ticker: string; since: Date }[]): Promise<Set<string>> {
  if (held.length === 0) return new Set();
  const rows = await db.select({ ticker: events.ticker, at: events.created_at, trust: sources.current_trust })
    .from(events).innerJoin(news_items, eq(events.news_item_id, news_items.id)).innerJoin(sources, eq(news_items.source_id, sources.id))
    .where(and(inArray(events.ticker, held.map((h) => h.ticker)), eq(events.direction, "bearish"), eq(events.confirmed, true),
      gt(events.materiality, ADVERSE_MIN_MATERIALITY - 1), gt(sources.current_trust, ADVERSE_MIN_TRUST - 1e-9)));
  const since = new Map(held.map((h) => [h.ticker, h.since]));
  return new Set(rows.filter((r) => r.at > (since.get(r.ticker) as Date)).map((r) => r.ticker));
}
