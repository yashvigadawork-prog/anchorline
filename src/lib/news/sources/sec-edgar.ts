// SEC EDGAR 8-K filings (spec Part 9.1 item 1, tier 1). Checked 13 Dec 2026, docs/VERIFIED_FACTS.md:
// - sec.gov robots.txt disallows /cgi-bin for every agent, so the "latest filings" Atom feed is NOT used.
//   The daily index under /Archives/edgar/daily-index/ is allowed and is what this module reads.
// - Fair access: at most 10 requests a second, and a declared User-Agent (SEC_USER_AGENT) on every request.
// - The daily company index is published in the evening of the filing day (about 22:00 New York), so filings
//   made on the day of a run show up in the next run. It lists the filing DATE only: publishedAt is set to
//   00:00 New York of that date (never fresher than the truth). The exact "Accepted" time is read from the
//   filing page during the link check (see secAcceptedAt in links.ts).
import { z } from "zod";
import { TIMEOUTS_MS } from "@/lib/jobs/retry";
import { nyLocalToUtc, tradingDateNY } from "@/lib/market/calendar";
import { ConfigError, ResponseShapeError } from "@/lib/safety/errors";
import { httpOk } from "../http";
import type { FetchOutcome, NewsItem, NewsSource } from "../types";
import { makeItem, outcomeFor, outcomeFromError, retrying, type SourceDeps } from "./common";

const BASE = "https://www.sec.gov";
/** The daily index lists companies A to Z, so the shared per-source cap of 60 would only ever reach names starting with A or B. */
export const SEC_ITEM_LIMIT = 400;
const FORMS = new Set(["8-K"]); // amendments (8-K/A) rarely carry a new event
/** Loop cap: never read more than this many daily index files in one run (a long weekend is 4). */
export const SEC_MAX_INDEX_DAYS = 5;

const TickerFileSchema = z.record(z.string(), z.object({ cik_str: z.number(), ticker: z.string(), title: z.string() }));

// "AGCO CORP /DE      8-K      880266      20261211    edgar/data/880266/0000880266-26-000083.txt"
const LINE = /^(.*\S)\s{2,}(\S+)\s+(\d{1,10})\s+(\d{8})\s+(edgar\/data\/\d+\/(\d{10}-\d{2}-\d{6})\.txt)\s*$/;

export interface SecFiling { company: string; form: string; cik: number; date: string; accession: string }

/** Parses a daily company index file (fixed-width text). Lines that do not fit are skipped. */
export function parseCompanyIndex(text: string): SecFiling[] {
  const out: SecFiling[] = [];
  for (const line of text.split("\n")) {
    const m = LINE.exec(line);
    if (!m) continue;
    const d = m[4];
    out.push({ company: m[1], form: m[2], cik: Number(m[3]), date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, accession: m[6] });
  }
  return out;
}

/** The filing's index page on sec.gov (an allowed path), the link an assessor can open. */
export const filingUrl = (f: Pick<SecFiling, "cik" | "accession">): string =>
  `${BASE}/Archives/edgar/data/${f.cik}/${f.accession.replace(/-/g, "")}/${f.accession}-index.htm`;

const quarterOf = (iso: string) => `${iso.slice(0, 4)}/QTR${Math.floor((Number(iso.slice(5, 7)) - 1) / 3) + 1}`;

function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = new Date(`${from}T12:00:00Z`); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) {
    out.push(d.toISOString().slice(0, 10));
  }
  return out.slice(-SEC_MAX_INDEX_DAYS);
}

export class SecEdgarSource implements NewsSource {
  readonly id = "sec-edgar";
  readonly tier = 1 as const;
  #tickers: Map<number, string> | null = null;

  constructor(private readonly deps: SourceDeps) {}

  async #get(path: string, signal: AbortSignal): Promise<string> {
    const ua = (this.deps.env ?? process.env).SEC_USER_AGENT?.trim();
    if (!ua) throw new ConfigError("config", "SEC_USER_AGENT is blank", { code: "SEC_USER_AGENT_MISSING" });
    const r = await retrying(this.deps, () =>
      httpOk(this.deps.fetch ?? fetch, "news", {
        url: `${BASE}${path}`, headers: { "User-Agent": ua, "Accept-Encoding": "gzip, deflate" },
        timeoutMs: TIMEOUTS_MS.newsSource, signal, redirect: "error",
      }));
    return r.text;
  }

  async #tickerMap(signal: AbortSignal): Promise<Map<number, string>> {
    if (this.#tickers) return this.#tickers;
    let raw: unknown;
    try { raw = JSON.parse(await this.#get("/files/company_tickers.json", signal)); } catch (e) {
      if (e instanceof SyntaxError) throw new ResponseShapeError("news", "SEC ticker file is not JSON", { code: "SEC_TICKERS_SHAPE" });
      throw e;
    }
    const parsed = TickerFileSchema.safeParse(raw);
    if (!parsed.success) throw new ResponseShapeError("news", "SEC ticker file shape changed", { code: "SEC_TICKERS_SHAPE" });
    const m = new Map<number, string>();
    for (const v of Object.values(parsed.data)) if (!m.has(v.cik_str)) m.set(v.cik_str, v.ticker); // first listed = main class
    this.#tickers = m;
    return m;
  }

  async fetchSince(since: Date, opts: { limit: number; signal: AbortSignal }): Promise<FetchOutcome> {
    try {
      const wanted = datesBetween(tradingDateNY(since), tradingDateNY(this.deps.clock.now()));
      // Which daily files exist: read each quarter's directory listing once (a missing file answers 403 from S3).
      const available = new Set<string>();
      for (const q of [...new Set(wanted.map(quarterOf))]) {
        const listing = await this.#get(`/Archives/edgar/daily-index/${q}/`, opts.signal);
        for (const m of listing.matchAll(/href="company\.(\d{8})\.idx"/g)) available.add(m[1]);
      }
      const days = wanted.filter((d) => available.has(d.replace(/-/g, ""))).reverse(); // newest first
      if (days.length === 0) return { items: [], status: "empty", detail: "no daily index published yet" };
      const tickers = await this.#tickerMap(opts.signal);
      const items: NewsItem[] = [];
      for (const day of days) {
        const text = await this.#get(`/Archives/edgar/daily-index/${quarterOf(day)}/company.${day.replace(/-/g, "")}.idx`, opts.signal);
        for (const f of parseCompanyIndex(text)) {
          if (items.length >= Math.max(opts.limit, SEC_ITEM_LIMIT)) break;
          const ticker = tickers.get(f.cik);
          if (!FORMS.has(f.form) || !ticker) continue; // no ticker: not a listed stock we can trade
          const item = makeItem({
            sourceId: this.id, externalId: f.accession, url: filingUrl(f),
            title: `${f.company} filed a Form ${f.form} with the SEC`,
            publisher: "SEC EDGAR",
            publishedAt: nyLocalToUtc(f.date, "00:00"),
            excerpt: `Form ${f.form} (current report) filed on ${f.date} by ${f.company}, CIK ${f.cik}, ticker ${ticker}. Filing time and items are on the filing page.`,
            tickers: [ticker],
          });
          if (item) items.push(item);
        }
      }
      return outcomeFor(items, `${days.length} daily index file(s)`);
    } catch (e) {
      return outcomeFromError(e);
    }
  }
}
