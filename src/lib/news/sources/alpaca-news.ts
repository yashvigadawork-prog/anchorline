// Alpaca News API (spec Part 9.1 item 1): GET /v1beta1/news on the Alpaca data host, same paper keys
// (verified with a real call on 13 Dec 2026, docs/VERIFIED_FACTS.md). The reply's `source` varies
// (benzinga, fiscal.ai, ...) and `url` points at the original publisher, so trust comes from the URL's domain.
// Alpaca hosts and keys stay inside src/lib/broker (code rule T-K1-18, T-K9-13): the HTTP call is injected as
// `getNewsPage`, one try per call that throws the shared AppError classes. Retries, paging and checks are here.
import { z } from "zod";
import { ConfigError, ResponseShapeError } from "@/lib/safety/errors";
import type { FetchOutcome, NewsItem, NewsSource } from "../types";
import { MAX_PAGES, makeItem, outcomeFor, outcomeFromError, retrying, type SourceDeps } from "./common";

const PAGE_LIMIT = 50; // the API's maximum

/** Query keys: start, end, sort, limit, include_content, page_token. Returns the parsed JSON reply. */
export type GetNewsPage = (query: Record<string, string>, signal: AbortSignal) => Promise<unknown>;

const NewsReplySchema = z.object({
  news: z.array(z.object({
    id: z.number(),
    headline: z.string(),
    summary: z.string().nullish(),
    created_at: z.string(),
    url: z.string().nullish(),
    source: z.string().nullish(),
    symbols: z.array(z.string()).nullish(),
  })),
  next_page_token: z.string().nullish(),
});

export class AlpacaNewsSource implements NewsSource {
  readonly id = "alpaca-news";
  readonly tier = 1 as const;
  constructor(private readonly deps: SourceDeps & { getNewsPage?: GetNewsPage }) {}

  async fetchSince(since: Date, opts: { limit: number; signal: AbortSignal }): Promise<FetchOutcome> {
    try {
      const get = this.deps.getNewsPage;
      if (!get) throw new ConfigError("config", "Alpaca news reader is not wired", { code: "ALPACA_NEWS_NOT_WIRED" });
      const items: NewsItem[] = [];
      let token: string | undefined;
      for (let page = 0; page < MAX_PAGES && items.length < opts.limit; page++) {
        const q: Record<string, string> = {
          start: since.toISOString(), end: this.deps.clock.now().toISOString(), sort: "desc",
          limit: String(Math.min(PAGE_LIMIT, opts.limit - items.length)), include_content: "false",
          ...(token ? { page_token: token } : {}),
        };
        const parsed = NewsReplySchema.safeParse(await retrying(this.deps, () => get(q, opts.signal)));
        if (!parsed.success) throw new ResponseShapeError("news", "Alpaca news reply shape changed", { code: "ALPACA_NEWS_SHAPE" });
        for (const n of parsed.data.news) {
          const item = makeItem({
            sourceId: this.id, externalId: String(n.id), url: n.url, title: n.headline,
            publisher: n.source ?? "", publishedAt: new Date(n.created_at), excerpt: n.summary, tickers: n.symbols ?? [],
          });
          if (item && item.publishedAt >= since) items.push(item);
        }
        token = parsed.data.next_page_token ?? undefined;
        if (!token) break;
      }
      return outcomeFor(items.slice(0, opts.limit));
    } catch (e) {
      return outcomeFromError(e);
    }
  }
}
