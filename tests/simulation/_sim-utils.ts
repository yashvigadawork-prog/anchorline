// Written by backend, to be reviewed.
import { SimBroker, type SimOptions } from "@/lib/broker/sim";
import { clientOrderId, type OrderIdKind } from "@/lib/broker/order-ids";
import type { GatedOrder, OrderRequest } from "@/lib/broker/types";
import { createFakeClock } from "@/lib/market/clock";

export const OPEN_TIME = new Date("2026-12-14T15:00:00Z"); // Monday, market open (14:30Z to 21:00Z)

export function makeSim(extra: Partial<SimOptions> = {}, start: Date = OPEN_TIME) {
  const clock = createFakeClock(start);
  const sim = new SimBroker({ clock, prices: { AAPL: 50, MSFT: 100 }, ...extra });
  return { sim, clock };
}

/** Test-only: the real gate (Step 3) is the only code that builds a GatedOrder. */
const gated = (o: OrderRequest) => o as GatedOrder;
export const buy = (code: string, qty: number, symbol = "AAPL"): GatedOrder =>
  gated({ kind: "entry_buy", symbol, qty, type: "market", timeInForce: "day", clientOrderId: clientOrderId(code, "B") });
export const sell = (code: string, qty: number, symbol = "AAPL"): GatedOrder =>
  gated({ kind: "exit_sell", symbol, qty, type: "market", timeInForce: "day", clientOrderId: clientOrderId(code, "S") });
export const stopOrder = (code: string, qty: number, stopPrice: number, symbol = "AAPL"): GatedOrder =>
  gated({ kind: "protective_stop", symbol, qty, type: "stop", stopPrice, timeInForce: "gtc", clientOrderId: clientOrderId(code, "STP") });
export const id = (code: string, kind: OrderIdKind) => clientOrderId(code, kind);
