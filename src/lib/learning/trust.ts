// Learning loop (spec 9.5, TRADING_POLICY section 11). Integer basis points; one transaction per closed trade; a re-run
// changes nothing (unique source+trade index and trades.learned_at). The AI is not involved. Never touches absolute limits.
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { events, news_items, source_trust_history, sources, trades } from "@/lib/db/schema";

export interface TrustUpdate { sourceId: number; tradeId: number; old: number; new: number; weight: 1 | 0.5; reason: string }
const NOT_CREDITED = new Set(["rule_change", "halt"]); // Karthik's decisions, not the news
const roundAway = (x: number) => (x < 0 ? -Math.round(-x) : Math.round(x)); // tie: away from zero (policy 11.2)

/** Pure. old and result are trust values 0..1; tradePct and spyPct are percents. */
export function trustStep(x: { old: number; weight: 1 | 0.5; tradePct: number; spyPct: number | null }): number {
  const oldBp = Math.round(x.old * 10_000), tp = Math.round(x.tradePct * 100), spy = x.spyPct === null ? 0 : Math.round(x.spyPct * 100);
  if (tp === 0) return oldBp / 10_000;
  const target = tp > 0 ? 10_000 : 0, ex = tp - spy;
  const m = tp > 0 ? Math.max(0, ex) : Math.max(0, -ex);
  const delta = roundAway((15 * (x.weight === 1 ? 2 : 1) * Math.min(400, m) * (target - oldBp)) / 80_000);
  return Math.min(9500, Math.max(1000, oldBp + delta)) / 10_000;
}

async function sourceOfEvent(db: Db, eventId: number): Promise<number | null> {
  const [r] = await db.select({ s: news_items.source_id }).from(events).innerJoin(news_items, eq(events.news_item_id, news_items.id)).where(eq(events.id, eventId));
  return r?.s ?? null;
}

export async function learnFromClosedTrades(db: Db, at: Date): Promise<TrustUpdate[]> {
  const done: TrustUpdate[] = [];
  const rows = await db.select().from(trades)
    .where(and(eq(trades.status, "closed"), isNull(trades.learned_at), isNotNull(trades.pnl_pct)))
    .orderBy(asc(trades.exit_at), asc(trades.id));
  for (const t of rows) {
    const weights = new Map<number, 1 | 0.5>();
    if (t.primary_event_id !== null) { const s = await sourceOfEvent(db, t.primary_event_id); if (s !== null) weights.set(s, 1); }
    for (const id of t.supporting_event_ids) { const s = await sourceOfEvent(db, id); if (s !== null && !weights.has(s)) weights.set(s, 0.5); }
    const credited = !NOT_CREDITED.has(t.exit_reason_code ?? "");
    const tradePct = Number(t.pnl_pct), spy = t.market_move_pct === null ? null : Number(t.market_move_pct);
    await db.transaction(async (tx) => {
      for (const [sourceId, weight] of weights) {
        const [src] = await tx.select().from(sources).where(eq(sources.id, sourceId));
        if (!src) continue;
        const nu = credited ? trustStep({ old: src.current_trust, weight, tradePct, spyPct: spy }) : src.current_trust;
        const reason = !credited ? "not credited: exit caused by a rule change" : spy === null ? "closed trade, no SPY data" : "closed trade vs SPY";
        const ins = await tx.insert(source_trust_history).values({
          source_id: sourceId, old: src.current_trust, new: nu, trade_id: t.id, reason, at, exit_reason_code: t.exit_reason_code, market_move_pct: t.market_move_pct,
        }).onConflictDoNothing().returning({ id: source_trust_history.id });
        if (ins.length === 0) continue; // already learned from this trade
        if (credited) {
          await tx.update(sources).set({ current_trust: nu, n_credited: sql`${sources.n_credited} + 1`, n_wins: tradePct > 0 ? sql`${sources.n_wins} + 1` : sources.n_wins }).where(eq(sources.id, sourceId));
        }
        done.push({ sourceId, tradeId: t.id, old: src.current_trust, new: nu, weight, reason });
      }
      await tx.update(trades).set({ learned_at: at }).where(eq(trades.id, t.id));
    });
  }
  return done;
}
