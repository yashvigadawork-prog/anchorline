// Trade move reconcile needs: open -> closed because the GTC stop filled at Alpaca (reason stop_loss).
import { transition } from "./transition";
import type { DbOrTx } from "./types";

export async function closeTradeFromFilledStop(
  db: DbOrTx, tradeId: number,
  fill: { price: number; qty: number; at: Date; entryPrice: number | null },
) {
  const pnl = fill.entryPrice == null ? null : (fill.price - fill.entryPrice) * fill.qty;
  return transition(db, "trade", tradeId, "closed", {
    from: "open", reason: "stop_loss: stop order filled at broker", at: fill.at,
    patch: {
      exit_reason_code: "stop_loss", exit_reason_text: "Stop order filled at the broker",
      exit_price: fill.price, exit_qty: fill.qty, exit_at: fill.at,
      pnl_usd: pnl, pnl_pct: pnl == null || !fill.entryPrice ? null : (pnl / (fill.entryPrice * fill.qty)) * 100,
      updated_at: fill.at,
    },
  });
}
