// Tavily news search: the fallback in the chain (spec Part 9.1 item 2, 7.7). POST https://api.tavily.com/search
// with a Bearer key; `search_depth: basic` costs 1 credit per call (docs read 13 Dec 2026, docs/VERIFIED_FACTS.md).
// One call per run (TAVILY_MAX_CALLS_PER_RUN), limited to publishers whose pages assessors can open.
import { z } from "zod";
import { TIMEOUTS_MS } from "@/lib/jobs/retry";
import { tradingDateNY } from "@/lib/market/calendar";
import { BudgetExceededError, ConfigError, ResponseShapeError } from "@/lib/safety/errors";
import { httpOk } from "../http";
import { domainOf } from "../text";
import type { FetchOutcome, NewsItem, NewsSource } from "../types";
import { makeItem, outcomeFor, outcomeFromError, retrying, type SourceDeps } from "./common";

export const TAVILY_MAX_CALLS_PER_RUN = 1;
const MAX_RESULTS = 20; // the API's maximum
/** Wire services and open major press (Part 9.2 tiers 1 to 3). Reuters and MarketWatch are left out: their robots.txt forbids automated fetching, so their links cannot be checked. */
export const TAVILY_DOMAINS = [
  "globenewswire.com", "prnewswire.com", "businesswire.com", "cnbc.com", "apnews.com", "finance.yahoo.com", "benzinga.com",
];
const QUERY = "company announces results OR acquisition OR agreement OR guidance OR approval OR offering";

const ReplySchema = z.object({
  results: z.array(z.object({
    title: z.string(), url: z.string(), content: z.string().nullish(), published_date: z.string().nullish(),
  })),
});

export class TavilySource implements NewsSource {
  readonly id = "tavily";
  readonly tier = 2 as const;
  #calls = 0;
  constructor(private readonly deps: SourceDeps) {}

  async fetchSince(since: Date, opts: { limit: number; signal: AbortSignal }): Promise<FetchOutcome> {
    try {
      const key = (this.deps.env ?? process.env).TAVILY_API_KEY?.trim();
      if (!key) throw new ConfigError("config", "TAVILY_API_KEY is blank", { code: "TAVILY_KEY_MISSING" });
      if (this.#calls >= TAVILY_MAX_CALLS_PER_RUN) throw new BudgetExceededError("news", "Tavily call cap reached for this run", { code: "TAVILY_RUN_CAP" });
      this.#calls++;
      const r = await retrying(this.deps, () => httpOk(this.deps.fetch ?? fetch, "news", {
        url: "https://api.tavily.com/search", method: "POST", timeoutMs: TIMEOUTS_MS.newsSource, signal: opts.signal, redirect: "error",
        headers: { Authorization: `Bearer ${key}` },
        body: {
          query: QUERY, topic: "news", search_depth: "basic", max_results: Math.min(MAX_RESULTS, opts.limit),
          start_date: tradingDateNY(since), filter_by_published_date: true, include_domains: TAVILY_DOMAINS,
        },
      }));
      let parsed;
      try { parsed = ReplySchema.safeParse(JSON.parse(r.text)); } catch { parsed = null; }
      if (!parsed?.success) throw new ResponseShapeError("news", "Tavily reply shape changed", { code: "TAVILY_SHAPE" });
      const items: NewsItem[] = [];
      for (const x of parsed.data.results) {
        if (!x.published_date) continue; // no date: freshness cannot be checked
        const item = makeItem({
          sourceId: this.id, externalId: x.url, url: x.url, title: x.title, publisher: domainOf(x.url) ?? "",
          publishedAt: new Date(x.published_date), excerpt: x.content, tickers: [], // Tavily does not tag tickers
        });
        if (item && item.publishedAt >= since) items.push(item);
      }
      return outcomeFor(items.slice(0, opts.limit));
    } catch (e) {
      return outcomeFromError(e);
    }
  }
}
