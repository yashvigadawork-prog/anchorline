// Held-stock news check (Yashvi's request, 14 Dec): every 2 hours while the market is open, read fresh news on the stocks we
// hold. At most 10 items and 10 small AI calls per check. The AI only fills the form; the sell rule is code (adverse.ts).
import { and, eq, inArray, isNull } from "drizzle-orm";
import { cycles, news_items, trades } from "@/lib/db/schema";
import type { JobDeps, JobRun } from "@/lib/jobs/context";
import { collectNews, saveNewsItems } from "@/lib/news/collect";
import { loadSources } from "@/lib/news/trust";
import { extractStage } from "./stages";

export const HELD_CHECK_SLOTS = ["1445", "1645", "1845", "2045"] as const; // UTC, every 2 hours inside US trading hours
export const HELD_MAX_ITEMS = 10;

export async function heldNewsCheck(run: JobRun, deps: JobDeps): Promise<{ checked: number }> {
  const { db, clock } = deps;
  if (!(HELD_CHECK_SLOTS as readonly string[]).includes(run.slot) || !deps.llm) return { checked: 0 };
  const held = await db.select().from(trades).where(inArray(trades.status, ["open", "closing"]));
  if (held.length === 0) return { checked: 0 };
  const [cy] = await db.select().from(cycles).where(and(eq(cycles.trading_date, run.tradingDate), eq(cycles.round, 1)));
  if (!cy) return { checked: 0 };
  const tickers = new Set(held.map((t) => t.ticker));
  const now = clock.now();
  const col = await collectNews({
    primaries: deps.news.primaries, fallbacks: [], previousClose: new Date(now.getTime() - 2 * 3600_000), sources: await loadSources(db),
    isTradingDay: false, signal: AbortSignal.timeout(Math.max(1000, run.deadline.getTime() - now.getTime())),
  });
  const mine = col.stories.map((s) => s.primary).filter((x) => x.item.tickers.some((t) => tickers.has(t)));
  const ids = await saveNewsItems(db, mine);
  const fresh = (await db.select().from(news_items).where(and(inArray(news_items.id, [...ids.values()]), isNull(news_items.cycle_id), eq(news_items.extract_status, "pending")))).slice(0, HELD_MAX_ITEMS);
  if (fresh.length === 0) return { checked: 0 };
  await db.update(news_items).set({ cycle_id: cy.id }).where(inArray(news_items.id, fresh.map((n) => n.id)));
  await extractStage({ cycleId: cy.id, tradingDate: run.tradingDate, llmRunId: `held-${run.tradingDate}-${run.slot}`, deadline: run.deadline, previousClose: now, isTradingDay: true },
    { db, llm: deps.llm, now: () => clock.now(), news: deps.news }, true, fresh.map((n) => n.id));
  return { checked: fresh.length };
}
