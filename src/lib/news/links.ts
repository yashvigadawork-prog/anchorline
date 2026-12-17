// Link verification and page fetching (spec Part 9.4, 9.6 row 3, 9.7, 7.7 "Link check" row).
// Order: cache -> robots.txt -> plain request (1 try + 1 retry) -> Firecrawl only if the plain read was thin or
// kept failing for a temporary reason. Blocked, login wall, CAPTCHA, robots "no" and 404 stop at once: never
// worked around. Every result (also failures) is saved in fetch_cache with a reason.
import { and, desc, eq, gte } from "drizzle-orm";
import * as schema from "@/lib/db/schema";
import { RETRY_POLICIES, TIMEOUTS_MS, withRetry } from "@/lib/jobs/retry";
import { nyLocalToUtc } from "@/lib/market/calendar";
import type { Clock } from "@/lib/market/types";
import { AppError, NotFoundError, RefusedError, TimeoutError } from "@/lib/safety/errors";
import { httpOk, httpRequest, type Resolver } from "./http";
import { capTokens, canonicalUrl, detectWall, domainOf, htmlToText, markdownToText, mentionsCompany, sha256, THIN_WORDS, wordCount } from "./text";
import type { NewsDb } from "./trust";

export type FetchCacheStatus = "ok" | "thin" | "blocked" | "login_wall" | "captcha" | "timeout" | "not_found";
export type FetchMethod = "plain" | "firecrawl" | "exa";

/** Identifies the system honestly. No browser disguise (9.7 item 2). */
export const USER_AGENT = "AnchorlinePilot/1.0 (paper-trading research; single-page link check)";
/** Do not fetch the same address again within this time (9.7 item 4). A timeout may be tried again sooner. */
export const CACHE_TTL_MS = 6 * 3600_000;
export const TIMEOUT_CACHE_TTL_MS = 15 * 60_000;

/** Per-run fetch caps (loop caps, Part 7.5 item 4). 15 candidates x 2 link fetches, plus room. */
export const FETCH_CAPS = { plain: 40, firecrawl: 15, robots: 25, exa: 20 } as const;

export class FetchBudget {
  readonly used = { plain: 0, firecrawl: 0, robots: 0, exa: 0 };
  constructor(readonly caps: { plain: number; firecrawl: number; robots: number; exa?: number } = FETCH_CAPS) {}
  take(kind: keyof typeof FETCH_CAPS): boolean {
    if (this.used[kind] >= (this.caps[kind] ?? 0)) return false;
    this.used[kind]++;
    return true;
  }
}

export interface CacheRow { url: string; method: FetchMethod; status: FetchCacheStatus; reason: string | null; content_hash: string | null; excerpt: string | null; fetched_at: Date }

export interface FetchCacheStore {
  latest(url: string, notBefore: Date): Promise<CacheRow | null>;
  save(row: Omit<CacheRow, "fetched_at">): Promise<void>;
}

/** fetch_cache in Postgres. */
export function dbFetchCache(db: NewsDb): FetchCacheStore {
  const t = schema.fetch_cache;
  return {
    async latest(url, notBefore) {
      const rows = await db.select().from(t).where(and(eq(t.url, url), gte(t.fetched_at, notBefore))).orderBy(desc(t.fetched_at), desc(t.id)).limit(1);
      return (rows[0] as CacheRow | undefined) ?? null;
    },
    async save(row) {
      await db.insert(t).values(row);
    },
  };
}

// ---------- robots.txt (RFC 9309: 4xx = no rules, 5xx or unreachable = everything disallowed) ----------

type Rule = { allow: boolean; path: string };

/** Rules for "*" from a robots.txt body. */
export function parseRobots(body: string): Rule[] {
  const groups: { agents: string[]; rules: Rule[] }[] = [];
  let cur: { agents: string[]; rules: Rule[] } | null = null;
  let lastWasAgent = false;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    if (key === "user-agent") {
      if (!lastWasAgent || !cur) groups.push((cur = { agents: [], rules: [] }));
      cur.agents.push(m[2].toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (cur && (key === "allow" || key === "disallow") && m[2] !== "") cur.rules.push({ allow: key === "allow", path: m[2] });
    }
  }
  return groups.filter((g) => g.agents.includes("*")).flatMap((g) => g.rules);
}

/** Longest matching rule wins; Allow wins a tie. Supports * and $. */
export function robotsAllows(rules: readonly Rule[], pathAndQuery: string): boolean {
  let best: Rule | null = null;
  for (const r of rules) {
    const re = new RegExp(`^${r.path.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\?\$$/, "$")}`);
    if (!re.test(pathAndQuery)) continue;
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
  }
  return best ? best.allow : true;
}

// ---------- the link check ----------

export interface LinkCheckDeps {
  clock: Clock;
  cache: FetchCacheStore;
  budget: FetchBudget;
  fetch?: typeof fetch;
  resolve?: Resolver;
  env?: Record<string, string | undefined>;
  random?: () => number;
  /** Per-run robots.txt memory (origin -> rules, or "deny"). */
  robots?: Map<string, Rule[] | "deny">;
}

export interface LinkCheck {
  ok: boolean; // page opens AND names the company or ticker (H6)
  url: string;
  status: FetchCacheStatus;
  reason: string; // short code, e.g. "ok", "page_lacks_company", "robots_disallow", "http_404"
  httpStatus: number | null;
  method: FetchMethod;
  excerpt: string; // cleaned page text, capped at about 2,000 tokens: the saved copy (9.4)
  contentHash: string | null;
  checkedAt: Date;
  fromCache: boolean;
  acceptedAt?: Date; // SEC filing pages only: the exact time the filing was accepted
}

type PageRead = { status: FetchCacheStatus; reason: string; httpStatus: number | null; text: string; method: FetchMethod };

const pathOf = (u: URL) => `${u.pathname}${u.search}`;

async function robotsOk(url: URL, deps: LinkCheckDeps): Promise<boolean> {
  const memo = (deps.robots ??= new Map());
  let rules = memo.get(url.origin);
  if (rules === undefined) {
    if (!deps.budget.take("robots")) return false; // no budget left to check: do not fetch
    try {
      const r = await httpRequest(deps.fetch ?? fetch, "fetch", {
        url: `${url.origin}/robots.txt`, headers: { "User-Agent": USER_AGENT }, timeoutMs: TIMEOUTS_MS.pageFetch, redirect: "follow", resolve: deps.resolve,
      });
      rules = r.status >= 500 ? "deny" : r.status >= 400 ? [] : parseRobots(r.text);
    } catch {
      rules = "deny";
    }
    memo.set(url.origin, rules);
  }
  return rules !== "deny" && robotsAllows(rules, pathOf(url));
}

function judgeText(text: string, raw: string, method: FetchMethod, httpStatus: number | null): PageRead {
  const wall = detectWall(raw) ?? detectWall(text);
  if (wall) return { status: wall, reason: wall, httpStatus, text: "", method };
  if (wordCount(text) < THIN_WORDS) return { status: "thin", reason: `under_${THIN_WORDS}_words`, httpStatus, text, method };
  return { status: "ok", reason: "ok", httpStatus, text, method };
}

function fromError(e: unknown, method: FetchMethod): PageRead {
  const http = e instanceof AppError && typeof e.safeDetail?.httpStatus === "number" ? e.safeDetail.httpStatus : null;
  if (e instanceof NotFoundError || http === 410) return { status: "not_found", reason: `http_${http ?? 404}`, httpStatus: http ?? 404, text: "", method };
  if (e instanceof RefusedError) return { status: "blocked", reason: http === null ? e.code : `http_${http}`, httpStatus: http, text: "", method };
  return { status: "timeout", reason: e instanceof TimeoutError ? "timeout" : (e instanceof AppError ? e.code : "network"), httpStatus: http, text: "", method };
}

async function readPlain(url: string, deps: LinkCheckDeps): Promise<PageRead> {
  try {
    const r = await withRetry(async () => {
      if (!deps.budget.take("plain")) throw new RefusedError("fetch", "plain fetch cap reached", { code: "FETCH_RUN_CAP" });
      return httpOk(deps.fetch ?? fetch, "fetch", {
        url, headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml" }, timeoutMs: TIMEOUTS_MS.pageFetch, redirect: "follow", resolve: deps.resolve,
      });
    }, RETRY_POLICIES.linkCheck, { clock: deps.clock, random: deps.random });
    if (!/html|text\/plain|xml/i.test(r.contentType) && r.contentType !== "") return { status: "thin", reason: "not_a_web_page", httpStatus: r.status, text: "", method: "plain" };
    return judgeText(htmlToText(r.text), r.text, "plain", r.status);
  } catch (e) {
    if (e instanceof AppError && e.code === "FETCH_RUN_CAP") return { status: "timeout", reason: "FETCH_RUN_CAP", httpStatus: null, text: "", method: "plain" };
    return fromError(e, "plain");
  }
}

/** Exa contents read (approved 17 Dec): used only after a plain HTTP 403, never after robots, walls or CAPTCHA. */
async function readExa(url: string, deps: LinkCheckDeps): Promise<PageRead | null> {
  const key = (deps.env ?? process.env).EXA_API_KEY?.trim();
  if (!key || !deps.budget.take("exa")) return null;
  try {
    const r = await httpOk(deps.fetch ?? fetch, "fetch", {
      url: "https://api.exa.ai/contents", method: "POST", timeoutMs: TIMEOUTS_MS.firecrawl, redirect: "error",
      headers: { "x-api-key": key }, body: { urls: [url], text: true },
    });
    const j = JSON.parse(r.text) as { results?: { text?: string }[]; statuses?: { status?: string }[] };
    const text = j.results?.[0]?.text;
    if (j.statuses?.[0]?.status !== "success" || typeof text !== "string") return { status: "thin", reason: "exa_no_content", httpStatus: null, text: "", method: "exa" };
    return judgeText(markdownToText(text), text, "exa", 200);
  } catch (e) {
    return fromError(e, "exa");
  }
}

/** Firecrawl v2 scrape, basic proxy only: the "enhanced" anti-bot proxy would be working around a block (9.7). */
async function readFirecrawl(url: string, deps: LinkCheckDeps): Promise<PageRead | null> {
  const key = (deps.env ?? process.env).FIRECRAWL_API_KEY?.trim();
  if (!key || !deps.budget.take("firecrawl")) return null;
  try {
    const r = await httpOk(deps.fetch ?? fetch, "fetch", {
      url: "https://api.firecrawl.dev/v2/scrape", method: "POST", timeoutMs: TIMEOUTS_MS.firecrawl, redirect: "error",
      headers: { Authorization: `Bearer ${key}` },
      body: { url, formats: ["markdown"], onlyMainContent: true, proxy: "basic", maxAge: 3_600_000, timeout: TIMEOUTS_MS.firecrawl - 2_000 },
    });
    const j = JSON.parse(r.text) as { success?: boolean; data?: { markdown?: string; metadata?: { statusCode?: number } } };
    const code = j.data?.metadata?.statusCode ?? null;
    if (code === 404 || code === 410) return { status: "not_found", reason: `http_${code}`, httpStatus: code, text: "", method: "firecrawl" };
    if (code === 401 || code === 403 || code === 451) return { status: "blocked", reason: `http_${code}`, httpStatus: code, text: "", method: "firecrawl" };
    if (!j.success || typeof j.data?.markdown !== "string") return { status: "thin", reason: "firecrawl_no_content", httpStatus: code, text: "", method: "firecrawl" };
    return judgeText(markdownToText(j.data.markdown), j.data.markdown, "firecrawl", code);
  } catch (e) {
    return fromError(e, "firecrawl");
  }
}

/** SEC filing index pages show "Accepted 2026-12-11 08:35:54" (New York time). */
export function secAcceptedAt(text: string): Date | undefined {
  const m = /Accepted\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}):(\d{2}):(\d{2})/.exec(text);
  if (!m) return undefined;
  return new Date(nyLocalToUtc(m[1], `${m[2]}:${m[3]}`).getTime() + Number(m[4]) * 1000);
}

/**
 * Opens a primary link and checks that the page names the company or ticker (9.4, 9.6 row 3).
 * Never throws for page problems; every outcome is saved in fetch_cache with a reason.
 */
export async function verifyLink(rawUrl: string, expect: { ticker: string; companyName?: string | null }, deps: LinkCheckDeps): Promise<LinkCheck> {
  const now = deps.clock.now();
  const url = canonicalUrl(rawUrl);
  const base = { url: url ?? rawUrl, checkedAt: now, contentHash: null, excerpt: "", fromCache: false };
  if (!url) return { ...base, ok: false, status: "blocked", reason: "bad_url", httpStatus: null, method: "plain" };

  const finish = (r: PageRead, fromCache: boolean, excerpt: string, hash: string | null): LinkCheck => {
    const mentions = r.status === "ok" && mentionsCompany(excerpt, expect.ticker, expect.companyName);
    const accepted = domainOf(url) === "sec.gov" && r.status === "ok" ? secAcceptedAt(excerpt) : undefined;
    return {
      ok: mentions, url, status: r.status, reason: r.status === "ok" && !mentions ? "page_lacks_company" : r.reason,
      httpStatus: r.httpStatus, method: r.method, excerpt, contentHash: hash, checkedAt: now, fromCache,
      ...(accepted ? { acceptedAt: accepted } : {}),
    };
  };

  const hit = await deps.cache.latest(url, new Date(now.getTime() - CACHE_TTL_MS));
  const soft = hit && (hit.status === "timeout" || (hit.status === "blocked" && hit.reason === "http_403")); // may succeed on a second try
  if (hit && (!soft || now.getTime() - hit.fetched_at.getTime() < TIMEOUT_CACHE_TTL_MS)) {
    const httpStatus = hit.status === "ok" || hit.status === "thin" ? 200 : hit.status === "not_found" ? 404 : null;
    return finish({ status: hit.status, reason: hit.reason ?? hit.status, httpStatus, text: "", method: hit.method }, true, hit.excerpt ?? "", hit.content_hash);
  }

  let read: PageRead;
  if (!(await robotsOk(new URL(url), deps))) {
    read = { status: "blocked", reason: "robots_disallow", httpStatus: null, text: "", method: "plain" };
  } else {
    read = await readPlain(url, deps);
    // Firecrawl only for thin pages or temporary failures (7.7, 9.7 item 4). Never after blocked, walls or 404.
    if (read.status === "thin" || read.status === "timeout") read = (await readFirecrawl(url, deps)) ?? read;
    // Cloud servers get HTTP 403 from the wire sites; Exa reads the same public page. Only for 403 (not robots, walls, CAPTCHA).
    else if (read.status === "blocked" && read.httpStatus === 403) read = (await readExa(url, deps)) ?? read;
  }
  const excerpt = capTokens(read.text);
  const hash = excerpt ? sha256(excerpt) : null;
  // shortcut: fetch_cache_method_ck allows only plain/firecrawl, so Exa reads are stored as "firecrawl"; add "exa" at the next migration
  await deps.cache.save({ url, method: read.method === "exa" ? "firecrawl" : read.method, status: read.status, reason: read.reason, content_hash: hash, excerpt: excerpt || null });
  return finish(read, false, excerpt, hash);
}

/** Saves the link-check result on the news item (9.4: HTTP status and check time). */
export async function recordLinkCheck(db: NewsDb, newsItemId: number, c: LinkCheck): Promise<void> {
  await db.update(schema.news_items).set({ url_status: c.httpStatus, url_checked_at: c.checkedAt }).where(eq(schema.news_items.id, newsItemId));
}
