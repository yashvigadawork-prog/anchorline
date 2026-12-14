// Shared parts of every NewsSource (spec Part 7.7 "News source" row, 9.1 item 4, 9.7 item 6).
import { RETRY_POLICIES, withRetry } from "@/lib/jobs/retry";
import type { Clock } from "@/lib/market/types";
import { AppError, ResponseShapeError } from "@/lib/safety/errors";
import { canonicalUrl, decodeEntities, wordCount } from "../text";
import type { FetchOutcome, NewsItem } from "../types";

/** Max characters kept in a source excerpt. The page text used for AI comes from the link check, not from here. */
export const EXCERPT_CHARS = 1_200;
/** An item whose title and excerpt hold fewer words than this is "thin". */
export const THIN_ITEM_WORDS = 8;
/** Pagination cap for any source (ARCHITECTURE section 7). */
export const MAX_PAGES = 10;

export interface SourceDeps {
  clock: Clock;
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
  random?: () => number;
}

/** One source call with the newsSource policy: 1 try + 2 retries on temporary errors only. */
export const retrying = <T>(deps: SourceDeps, fn: () => Promise<T>): Promise<T> =>
  withRetry(() => fn(), RETRY_POLICIES.newsSource, { clock: deps.clock, random: deps.random });

const SYMBOL_RE = /^[A-Z][A-Z0-9.]{0,9}$/;

/** Builds a NewsItem in the common shape, or null when it has no usable link or title. */
export function makeItem(x: {
  sourceId: string; externalId: string; url: string | null | undefined; title: string; publisher: string;
  publishedAt: Date; excerpt?: string | null; tickers?: readonly string[];
}): NewsItem | null {
  const url = x.url ? canonicalUrl(x.url) : null;
  const title = clean(x.title, 300);
  if (!url || !title || Number.isNaN(x.publishedAt.getTime())) return null;
  return {
    sourceId: x.sourceId,
    externalId: x.externalId,
    url,
    title,
    publisher: clean(x.publisher, 100),
    publishedAt: x.publishedAt,
    excerpt: clean(x.excerpt ?? "", EXCERPT_CHARS),
    // Tickers only from the source's own tags, never read out of article text.
    tickers: [...new Set((x.tickers ?? []).map((t) => t.trim().toUpperCase()).filter((t) => SYMBOL_RE.test(t)))],
  };
}

const clean = (s: string, max: number) =>
  decodeEntities(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim().slice(0, max);

export const isThinItem = (i: NewsItem): boolean => wordCount(`${i.title} ${i.excerpt}`) < THIN_ITEM_WORDS;

/** Turns items into a status: empty, thin (only empty or boilerplate text), or ok. */
export function outcomeFor(items: NewsItem[], detail?: string): FetchOutcome {
  if (items.length === 0) return { items, status: "empty", detail };
  if (items.every(isThinItem)) return { items: [], status: "thin", detail: "only empty or boilerplate text" };
  return { items: items.filter((i) => !isThinItem(i)), status: "ok", detail };
}

/** Never throws (NewsSource contract): refused/forbidden = blocked, anything else = error. */
export function outcomeFromError(e: unknown): FetchOutcome {
  if (e instanceof AppError) {
    const http = e.safeDetail?.httpStatus;
    const blocked = http === 401 || http === 403 || http === 451;
    return { items: [], status: blocked ? "blocked" : "error", detail: `${e.code}${e instanceof ResponseShapeError ? " (reply shape)" : ""}` };
  }
  return { items: [], status: "error", detail: "unexpected error" };
}
