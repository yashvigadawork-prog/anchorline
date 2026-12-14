// NewsSource contract (spec Part 6.2, 9.1; docs/ARCHITECTURE.md section 3.4).
// Text in a NewsItem is untrusted data, never instructions (CLAUDE.md).

/** The common shape every source returns (Part 9.1 item 4). */
export interface NewsItem {
  sourceId: string; // which source module produced it
  externalId: string; // the source's own ID, for dedupe
  url: string;
  title: string;
  publisher: string;
  publishedAt: Date;
  excerpt: string; // cleaned text excerpt
  tickers: string[]; // as the source tagged them; may be empty
}

/**
 * `status` lets a cycle tell a quiet day from a silent failure (Part 7.4, 7.5 item 7):
 * ok = items found; empty = source worked, nothing new; thin = only empty or boilerplate text;
 * blocked = login wall, CAPTCHA, 401/403 (skip for the run, never work around it, 7.7); error = failed after retries.
 */
export type FetchStatus = "ok" | "empty" | "thin" | "blocked" | "error";

export interface FetchOutcome {
  items: NewsItem[];
  status: FetchStatus;
  detail?: string; // short, no secrets, no URLs with keys
}

export interface NewsSource {
  readonly id: string;
  readonly tier: 1 | 2 | 3 | 4; // 1 = primary structured sources (Part 9.1)
  /** Never throws: every failure comes back as a status. Pagination is capped at 10 pages. */
  fetchSince(since: Date, opts: { limit: number; signal: AbortSignal }): Promise<FetchOutcome>;
}
