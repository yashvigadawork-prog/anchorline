// SEC 8-K reader (approved 19 Dec 2026). The daily index gives only "Form 8-K filed", so the AI could never call a filing an event.
// This reads the filing's index page (item codes, accepted time, document list) and, for the items that can be news, the press
// release or filing text. Public sec.gov pages only, sequential, with the declared User-Agent and a pause (SEC fair access: 10 a second).
import { and, eq, inArray, like } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { news_items, sources } from "@/lib/db/schema";
import { TIMEOUTS_MS } from "@/lib/jobs/retry";
import { nyLocalToUtc } from "@/lib/market/calendar";
import { httpOk } from "./http";
import { htmlToText } from "./text";

const BASE = "https://www.sec.gov";
export const GENERIC_MARK = "Filing time and items are on the filing page.";
/** Items that can carry company news: material agreement, acquisition, results, other events. Not director votes, bylaws or exhibits only. */
export const NEWSY_ITEMS = new Set(["1.01", "2.01", "2.02", "7.01", "8.01"]);
export const INDEX_CAP = 200;
export const EXHIBIT_CAP = 40;
export const BODY_CHARS = 1800;

export interface FilingInfo { accepted: string | null; items: { code: string; title: string }[]; docs: { path: string; type: string }[] }

export function parseFilingIndex(html: string): FilingInfo {
  const accepted = /Accepted<\/div>\s*<div class="info">(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})<\/div>/.exec(html)?.[1] ?? null;
  const block = /<div class="infoHead">Items<\/div>\s*<div class="info">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
  const items = block.split(/<br\s*\/?>/i).map((s) => /Item\s+(\d\.\d{2})\s*:?\s*(.*)$/.exec(s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim())).filter((m): m is RegExpExecArray => !!m).map((m) => ({ code: m[1], title: m[2].trim() }));
  const docs: { path: string; type: string }[] = [];
  for (const row of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...row[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1]);
    const href = cells[2] ? /href="([^"]+)"/.exec(cells[2])?.[1] : undefined;
    const type = cells[3]?.replace(/<[^>]+>/g, "").trim();
    if (!href || !type) continue;
    const path = href.replace(/^\/ix\?doc=/, "");
    if (/^\/Archives\/edgar\/data\/\d+\/\d+\/[^?#]+\.(htm|html|txt)$/i.test(path)) docs.push({ path, type });
  }
  return { accepted, items, docs };
}

/** The press release (EX-99.x) if there is one, else the filing's own main document. */
export function pickDocument(docs: FilingInfo["docs"]): string | null {
  return (docs.find((d) => /^EX-99\.1$/i.test(d.type)) ?? docs.find((d) => /^EX-99/i.test(d.type)) ?? docs.find((d) => /^8-K$/i.test(d.type)))?.path ?? null;
}

export function bodyExcerpt(text: string): string {
  const t = text.replace(/\s+/g, " ").trim().replace(/^EX-\S+\s+\d+\s+\S+\.html?\s+/i, ""); // drop the document header line
  const at = t.search(/\bItem\s+\d\.\d{2}\b/i); // skip the cover page of the filing itself
  return t.slice(at >= 0 && at < 4000 ? at : 0, (at >= 0 && at < 4000 ? at : 0) + BODY_CHARS);
}

export function buildExcerpt(base: string, info: FilingInfo, body: string | null): string {
  const head = base.replace(GENERIC_MARK, "").trim();
  const accepted = info.accepted ? ` Accepted by the SEC on ${info.accepted} New York time.` : "";
  const items = info.items.length ? ` Items: ${info.items.map((i) => `${i.code} ${i.title}`).join("; ")}.` : "";
  return `${head}${accepted}${items}${body ? ` Filing text: ${body}` : ""}`.slice(0, 2600);
}

export interface FilingDeps { fetch?: typeof fetch; userAgent?: string; pauseMs?: number; now: () => Date; deadline: Date; previousClose?: Date }

/** Fills in the excerpt of this cycle's pending SEC items. Any failure leaves the item as it was. Returns how many were enriched. */
export async function enrichSecFilings(db: Db, cycleId: number, d: FilingDeps): Promise<number> {
  const ua = d.userAgent?.trim();
  if (!ua) return 0;
  const sec = await db.select({ id: sources.id }).from(sources).where(like(sources.name, "SEC EDGAR%"));
  if (!sec.length) return 0;
  const rows = await db.select().from(news_items).where(and(eq(news_items.cycle_id, cycleId), eq(news_items.extract_status, "pending"), inArray(news_items.source_id, sec.map((s) => s.id)), like(news_items.excerpt, `%${GENERIC_MARK}%`))).limit(INDEX_CAP);
  const get = async (path: string) => (await httpOk(d.fetch ?? fetch, "news", { url: `${BASE}${path}`, headers: { "User-Agent": ua, "Accept-Encoding": "gzip, deflate" }, timeoutMs: TIMEOUTS_MS.newsSource, redirect: "error" })).text;
  const pause = () => new Promise((r) => setTimeout(r, d.pauseMs ?? 120));
  let done = 0, exhibits = 0;
  for (const row of rows) {
    if (d.now() >= d.deadline) break;
    try {
      const u = new URL(row.url);
      if (u.host !== "www.sec.gov" || !u.pathname.startsWith("/Archives/edgar/data/")) continue;
      const info = parseFilingIndex(await get(u.pathname));
      await pause();
      const excerpt = buildExcerpt(row.excerpt ?? "", info, null);
      // Code drops what cannot be a fresh event: accepted before the previous close, or only routine items (votes, bylaws, exhibits). No AI call is spent on them.
      const acceptedAt = info.accepted ? nyLocalToUtc(info.accepted.slice(0, 10), info.accepted.slice(11, 16)) : null;
      if (acceptedAt && d.previousClose && acceptedAt.getTime() <= d.previousClose.getTime()) {
        await db.update(news_items).set({ excerpt, extract_status: "dropped", extract_reason: "filed_before_previous_close" }).where(eq(news_items.id, row.id));
        continue;
      }
      if (info.items.length > 0 && !info.items.some((i) => NEWSY_ITEMS.has(i.code))) {
        await db.update(news_items).set({ excerpt, extract_status: "dropped", extract_reason: "routine_filing_items" }).where(eq(news_items.id, row.id));
        continue;
      }
      let body: string | null = null;
      if (exhibits < EXHIBIT_CAP) {
        const doc = pickDocument(info.docs);
        if (doc) { exhibits++; body = bodyExcerpt(htmlToText(await get(doc))); await pause(); }
      }
      await db.update(news_items).set({ excerpt: buildExcerpt(row.excerpt ?? "", info, body) }).where(eq(news_items.id, row.id));
      done++;
    } catch { /* keep the generic excerpt; the AI will drop it as before */ }
  }
  return done;
}
