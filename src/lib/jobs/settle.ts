// After a trade closes: market move over the same days (SPY) for the learning step (spec 9.5). Idempotent.
import { and, eq, isNull } from "drizzle-orm";
import type { BrokerAdapter } from "@/lib/broker/types";
import type { Db } from "@/lib/db/client";
import { trades } from "@/lib/db/schema";
import { tradingDateNY } from "@/lib/market/calendar";

export async function settleClosedTrades(db: Db, market: Pick<BrokerAdapter, "getDailyBars">, now: Date): Promise<number> {
  const rows = await db.select().from(trades).where(and(eq(trades.status, "closed"), isNull(trades.market_move_pct)));
  if (rows.length === 0) return 0;
  const spy = (await market.getDailyBars(["SPY"], 40)).SPY ?? [];
  let done = 0;
  for (const t of rows) {
    const from = tradingDateNY(t.entry_at ?? t.created_at), to = tradingDateNY(t.exit_at ?? now);
    const a = spy.find((b) => b.date === from), z = spy.find((b) => b.date === to);
    if (!a || !z || a.open <= 0) continue; // today's bar is not final yet: try again on the next postclose
    await db.update(trades).set({ market_move_pct: ((z.close - a.open) / a.open) * 100, updated_at: now }).where(eq(trades.id, t.id));
    done++;
  }
  return done;
}
