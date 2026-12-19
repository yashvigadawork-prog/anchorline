// Decide pipeline, stages 1 and 2 (ARCHITECTURE 14.3): collect news, then let the AI read each item (Prompt A).
// The AI only fills a form; code keeps or drops each event. Outside text is data: toAiSafeText strips links, emails, instructions.
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { events, news_items } from "@/lib/db/schema";
import type { LlmClient } from "@/lib/llm/types";
import { collectNews, saveNewsItems } from "@/lib/news/collect";
import { enrichSecFilings } from "@/lib/news/sec-filing";
import { loadSources } from "@/lib/news/trust";
import { toAiSafeText } from "@/lib/news/text";
import type { NewsSource } from "@/lib/news/types";
import { getPrompt } from "@/prompts";
import { inventedTickers } from "@/prompts/checks";
import { queueAlert } from "../jobs/alerts";

export type StageOutcome = { status: "done" } | { status: "more"; left: number } | { status: "quiet"; reason: string } | { status: "failed"; reason: string };
export interface StageArgs { cycleId: number; tradingDate: string; llmRunId: string; deadline: Date; previousClose: Date; isTradingDay: boolean; onlyNew?: boolean }
export interface StageDeps { db: Db; llm: LlmClient | null; now: () => Date; news: { primaries: NewsSource[]; fallbacks: NewsSource[] }; secUserAgent?: string; fetch?: typeof fetch }

export const MAX_ITEMS_PER_CYCLE = 240;
const PARALLEL = 4;

export async function collectStage(a: StageArgs, d: StageDeps): Promise<StageOutcome> {
  const srcRows = await loadSources(d.db);
  const col = await collectNews({
    primaries: d.news.primaries, fallbacks: d.news.fallbacks, previousClose: a.previousClose, sources: srcRows,
    isTradingDay: a.isTradingDay, signal: AbortSignal.timeout(Math.max(1000, a.deadline.getTime() - d.now().getTime())),
  });
  const items = col.stories.flatMap((s) => [s.primary, ...s.supporting]);
  const ids = await saveNewsItems(d.db, items);
  // A later round must not take items an earlier round already owns (it would re-read old news and re-propose old events).
  const owned = a.onlyNew && ids.size ? new Set((await d.db.select({ id: news_items.id }).from(news_items).where(and(inArray(news_items.id, [...ids.values()]), isNotNull(news_items.cycle_id)))).map((r) => r.id)) : new Set<number>();
  for (const [url, id] of [...ids]) if (owned.has(id)) ids.delete(url);
  for (const s of col.stories) { // supporting items are kept as evidence but never extracted on their own
    const prim = ids.get(s.primary.item.url);
    if (prim !== undefined) await d.db.update(news_items).set({ cycle_id: a.cycleId }).where(eq(news_items.id, prim));
    for (const sup of s.supporting) {
      const id = ids.get(sup.item.url);
      if (id !== undefined) await d.db.update(news_items).set({ cycle_id: a.cycleId, extract_status: "dropped", extract_reason: "supporting" }).where(eq(news_items.id, id));
    }
  }
  // SEC 8-Ks arrive as bare notices; read each filing page so the AI sees the items and the press release (needs SEC_USER_AGENT).
  await enrichSecFilings(d.db, a.cycleId, { fetch: d.fetch, userAgent: d.secUserAgent, now: d.now, deadline: a.deadline, previousClose: a.previousClose }).catch(() => 0);
  if (col.verdict === "no_news_collected") {
    await queueAlert(d.db, { key: "no-news", subject: "No news could be collected", text: col.reportLine, at: d.now() });
    return { status: "quiet", reason: "no_news_collected" };
  }
  return { status: "done" };
}

export async function extractStage(a: StageArgs, d: StageDeps, finalSlot = false, onlyIds?: number[]): Promise<StageOutcome> {
  const pending = (await d.db.select().from(news_items).where(and(eq(news_items.cycle_id, a.cycleId), eq(news_items.extract_status, "pending")))).filter((n) => !onlyIds || onlyIds.includes(n.id));
  if (!d.llm) return { status: "failed", reason: "ai_unavailable" };
  const done = (await d.db.select({ n: sql<number>`count(*)::int` }).from(news_items).where(and(eq(news_items.cycle_id, a.cycleId), eq(news_items.extract_status, "done"))))[0].n;
  let budget = Math.max(0, MAX_ITEMS_PER_CYCLE - done);
  const prompt = getPrompt("event_extractor");
  const queue = [...pending];
  let aiDown = false;
  const work = async () => {
    for (;;) {
      if (d.now() >= a.deadline || budget <= 0 || aiDown) return;
      const it = queue.shift();
      if (!it) return;
      budget--;
      const safe = toAiSafeText(`${it.excerpt ?? ""}`);
      const input = { id: String(it.id), published: it.published_at?.toISOString() ?? "", publisher: it.publisher ?? "", symbols: it.tickers, title: toAiSafeText(it.title).text, text: safe.text };
      const r = await d.llm!.generateJson({ stage: "extract", promptName: prompt.name, promptVersion: prompt.version, tier: prompt.tier, system: prompt.system, input: prompt.buildInput(input), schema: prompt.schema, runId: a.llmRunId, maxOutputTokens: prompt.maxOutputTokens });
      if (!r.ok) {
        if (r.reason === "budget" || r.reason === "call_cap" || r.reason === "unavailable" || r.reason === "queued") { aiDown = true; queue.unshift(it); return; }
        await d.db.update(news_items).set({ extract_status: "failed", extract_reason: r.reason }).where(eq(news_items.id, it.id));
        continue;
      }
      const o = r.data;
      // Code keeps the event only if it is specific, confirmed, and the ticker is written in the item text or feed symbols (9.6).
      const inText = o.primary_ticker !== null && inventedTickers([o.primary_ticker], `${input.title} ${input.text} ${input.symbols.join(" ")}`).length === 0;
      if (!o.is_tradeable_event || !o.primary_ticker || !inText) {
        await d.db.update(news_items).set({ extract_status: "dropped", extract_reason: o.not_tradeable_reason ?? (o.primary_ticker && !inText ? "ticker_not_in_text" : "no_ticker") }).where(eq(news_items.id, it.id));
        continue;
      }
      await d.db.insert(events).values({
        news_item_id: it.id, ticker: o.primary_ticker, event_type: o.event_type, direction: o.direction, materiality: o.materiality, surprise: o.surprise,
        confirmed: o.is_confirmed, novelty: o.novelty, priced_in: o.likely_priced_in, horizon: String(o.expected_horizon_days), summary: o.summary,
        key_facts: o.key_facts, confidence: o.confidence, sector: o.sector, main_risk: o.main_risk, prompt_version: prompt.version, model: r.model, created_at: d.now(),
      });
      await d.db.update(news_items).set({ extract_status: "done" }).where(eq(news_items.id, it.id));
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, work));
  const left = (await d.db.select({ n: sql<number>`count(*)::int` }).from(news_items).where(and(eq(news_items.cycle_id, a.cycleId), eq(news_items.extract_status, "pending"))))[0].n;
  if (left === 0) return { status: "done" };
  if (finalSlot || aiDown) {
    await d.db.update(news_items).set({ extract_status: "failed", extract_reason: "budget" }).where(and(eq(news_items.cycle_id, a.cycleId), eq(news_items.extract_status, "pending")));
    return left > 0 && done === 0 && aiDown ? { status: "failed", reason: "ai_unavailable" } : { status: "done" };
  }
  return { status: "more", left };
}
