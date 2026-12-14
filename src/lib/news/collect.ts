// The news cycle's collection step (spec Part 9.1 item 5, 9.3, 7.4 "quiet or failed", 7.5 item 7, 7.7).
// Primary sources run in parallel; one failing never stops the cycle. If any primary failed, the fallback
// chain runs in order until one source works. Items are de-duplicated into stories, each with one primary
// source (highest trust that may be primary) and supporting sources.
import { sql } from "drizzle-orm";
import * as schema from "@/lib/db/schema";
import { AlpacaNewsSource, type GetNewsPage } from "./sources/alpaca-news";
import type { SourceDeps } from "./sources/common";
import { SecEdgarSource } from "./sources/sec-edgar";
import { TavilySource } from "./sources/tavily";
import { sha256 } from "./text";
import { resolveSource, roleFor, type NewsDb, type SourceRow } from "./trust";
import type { FetchOutcome, FetchStatus, NewsItem, NewsSource } from "./types";

/** Items kept per source per run (loop cap; ARCHITECTURE section 7 sets 120 items extracted per cycle). */
export const ITEMS_PER_SOURCE = 60;
/** Look back this much before the previous close (9.3 "a small overlap"). */
export const FRESHNESS_OVERLAP_MS = 30 * 60_000;
/** Two headlines this similar (word overlap) about the same tickers within the window are one story. */
export const SAME_STORY_SIMILARITY = 0.5;
export const SAME_STORY_WINDOW_MS = 36 * 3600_000;

export interface SourceReport { id: string; status: FetchStatus; count: number; detail?: string; fallback: boolean }

export interface Story {
  primary: SourcedItem;
  supporting: SourcedItem[];
  tickers: string[];
}
export interface SourcedItem { item: NewsItem; source: SourceRow }

export interface Collection {
  /** "collected" = at least one usable item; "no_news_collected" = treat as a source failure (7.4). */
  verdict: "collected" | "no_news_collected";
  reportLine: string;
  sources: SourceReport[];
  stories: Story[];
  dropped: { excluded: number; ignoredTrust: number; stale: number; duplicates: number };
}

const failed = (s: FetchStatus) => s === "thin" || s === "blocked" || s === "error";

async function runOne(src: NewsSource, since: Date, signal: AbortSignal): Promise<FetchOutcome> {
  try {
    return await src.fetchSince(since, { limit: ITEMS_PER_SOURCE, signal });
  } catch {
    return { items: [], status: "error", detail: "source threw" }; // contract says never throws; belt and braces
  }
}

/** Start of the freshness window: the previous close minus the overlap (weekends and holidays already in `previousClose`). */
export const freshSince = (previousClose: Date): Date => new Date(previousClose.getTime() - FRESHNESS_OVERLAP_MS);

export async function collectNews(args: {
  primaries: readonly NewsSource[];
  fallbacks: readonly NewsSource[]; // in chain order; Exa stays off
  previousClose: Date;
  sources: readonly SourceRow[];
  isTradingDay: boolean;
  signal: AbortSignal;
}): Promise<Collection> {
  const since = freshSince(args.previousClose);
  const results = await Promise.all(args.primaries.map((s) => runOne(s, since, args.signal)));
  const reports: SourceReport[] = args.primaries.map((s, i) => ({ id: s.id, status: results[i].status, count: results[i].items.length, detail: results[i].detail, fallback: false }));
  const items = results.flatMap((r) => r.items);
  if (reports.some((r) => failed(r.status))) {
    for (const fb of args.fallbacks) {
      const r = await runOne(fb, since, args.signal);
      reports.push({ id: fb.id, status: r.status, count: r.items.length, detail: r.detail, fallback: true });
      items.push(...r.items);
      if (r.status === "ok" || r.status === "empty") break;
    }
  }
  const { stories, dropped } = groupStories(items, args.sources, since);
  const usable = stories.length;
  // 7.4: zero items (or only boilerplate) on a trading day is a source failure, not a quiet day.
  const verdict = usable === 0 && args.isTradingDay ? "no_news_collected" : "collected";
  const reportLine = verdict === "no_news_collected"
    ? "No news could be collected. This is a source failure, not a quiet day."
    : usable === 0 ? "No trading today; no news items." : `Sources worked: ${usable} news stories collected.`;
  return { verdict, reportLine, sources: reports, stories, dropped };
}

// ---------- de-duplication (9.3) ----------

const STOP = new Set("a an and the of to in on for with by at from as is are its it inc corp co ltd plc llc announces announce reports report says said update new".split(" "));
const words = (t: string) => new Set(t.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(" ").filter((w) => w.length > 1 && !STOP.has(w)));

export function similarity(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (x.size === 0 || y.size === 0) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both);
}

const sameTickers = (a: NewsItem, b: NewsItem) =>
  a.tickers.length === 0 || b.tickers.length === 0 || a.tickers.some((t) => b.tickers.includes(t));

function sameStory(a: NewsItem, b: NewsItem): boolean {
  if (a.url === b.url) return true;
  if (Math.abs(a.publishedAt.getTime() - b.publishedAt.getTime()) > SAME_STORY_WINDOW_MS) return false;
  return sameTickers(a, b) && similarity(a.title, b.title) >= SAME_STORY_SIMILARITY;
}

/** Better primary first: may be primary, not paywalled, higher trust, then earlier. */
function rank(a: SourcedItem, b: SourcedItem): number {
  const p = (x: SourcedItem) => (roleFor(x.source) === "primary" ? 0 : 1);
  return p(a) - p(b) || Number(a.source.paywalled) - Number(b.source.paywalled)
    || b.source.current_trust - a.source.current_trust || a.item.publishedAt.getTime() - b.item.publishedAt.getTime();
}

export function groupStories(items: readonly NewsItem[], sources: readonly SourceRow[], since: Date) {
  const dropped = { excluded: 0, ignoredTrust: 0, stale: 0, duplicates: 0 };
  const groups: SourcedItem[][] = [];
  for (const item of items) {
    const source = resolveSource(item.url, sources);
    if (!source) { dropped.excluded++; continue; }
    if (roleFor(source) === "ignored") { dropped.ignoredTrust++; continue; }
    // SEC items carry a date only (00:00 New York); keep them when the date is on or after the window's date.
    const stale = item.sourceId === "sec-edgar" ? item.publishedAt.getTime() < since.getTime() - 24 * 3600_000 : item.publishedAt < since;
    if (stale) { dropped.stale++; continue; }
    const g = groups.find((grp) => grp.some((x) => sameStory(x.item, item)));
    if (g) {
      if (g.some((x) => x.item.url === item.url)) { dropped.duplicates++; continue; }
      g.push({ item, source });
    } else groups.push([{ item, source }]);
  }
  const stories: Story[] = groups.map((g) => {
    const sorted = [...g].sort(rank);
    return { primary: sorted[0], supporting: sorted.slice(1), tickers: [...new Set(g.flatMap((x) => x.item.tickers))] };
  });
  return { stories, dropped };
}

// ---------- storage ----------

/**
 * Saves items in news_items. external_id is the canonical URL, so the same article found by two modules, or in
 * two runs, is stored once (unique source_id + external_id). Returns the row id per URL.
 */
export async function saveNewsItems(db: NewsDb, items: readonly SourcedItem[]): Promise<Map<string, number>> {
  const ids = new Map<string, number>();
  for (const { item, source } of items) {
    const rows = await db.insert(schema.news_items).values({
      source_id: source.id, external_id: item.url, url: item.url, title: item.title, publisher: item.publisher || null,
      published_at: item.publishedAt, excerpt: item.excerpt || null, content_hash: sha256(`${item.title}\n${item.excerpt}`), tickers: item.tickers,
    }).onConflictDoUpdate({
      target: [schema.news_items.source_id, schema.news_items.external_id],
      set: { url: sql`${schema.news_items.url}` }, // no change; returns the existing id
    }).returning({ id: schema.news_items.id });
    ids.set(item.url, rows[0].id);
  }
  return ids;
}

/**
 * The chain used in production (9.1): SEC EDGAR and Alpaca News in parallel; Tavily as the fallback. Exa stays off.
 * `getNewsPage` comes from the Alpaca adapter (src/lib/broker); without it the Alpaca source reports "error".
 */
export function defaultChain(deps: SourceDeps & { getNewsPage?: GetNewsPage }): { primaries: NewsSource[]; fallbacks: NewsSource[] } {
  return { primaries: [new SecEdgarSource(deps), new AlpacaNewsSource(deps)], fallbacks: [new TavilySource(deps)] };
}
