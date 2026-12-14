// Cancel the protective stop before selling (spec Part 8.4, 8.4a). An open stop reserves the shares
// (Alpaca position `qty_available` is shares minus open orders), so a market sell would be refused.
// A cancel is accepted at once (HTTP 204) but the order passes through pending_cancel, so confirm it is final.
import type { Clock } from "@/lib/market/types";
import { TimeoutError, FINAL_ORDER_STATUSES, type BrokerAdapter, type BrokerOrder } from "./types";

export type StopCancelOutcome =
  | { outcome: "no_stop" } // no such order at the broker
  | { outcome: "cancelled"; order: BrokerOrder } // final and not filled: the shares are free
  | { outcome: "filled"; order: BrokerOrder }; // the stop filled (fully or in part) first: re-read the position before selling

export async function cancelStopBeforeSell(
  broker: BrokerAdapter, clock: Clock, stopClientOrderId: string, opts: { maxPolls?: number; pollMs?: number } = {},
): Promise<StopCancelOutcome> {
  const { maxPolls = 5, pollMs = 1_000 } = opts;
  let order = await broker.getOrderByClientId(stopClientOrderId);
  if (!order) return { outcome: "no_stop" };
  if (!FINAL_ORDER_STATUSES.includes(order.status)) await broker.cancelOrder(order.brokerOrderId);
  for (let poll = 0; ; poll++) {
    if (order && FINAL_ORDER_STATUSES.includes(order.status)) {
      return order.filledQty > 0 ? { outcome: "filled", order } : { outcome: "cancelled", order };
    }
    if (poll >= maxPolls) break;
    await clock.sleep(pollMs);
    order = await broker.getOrderByClientId(stopClientOrderId);
  }
  throw new TimeoutError("alpaca", "Stop cancel is not confirmed yet. Do not sell; try again.", { code: "ALPACA_STOP_CANCEL_PENDING" });
}

/** Cancels the unfilled rest of a part-filled entry buy so the position stays what its stop covers (only place besides the stop cancel that cancels). */
export async function cancelBuyRemainder(broker: BrokerAdapter, brokerOrderId: string): Promise<void> {
  await broker.cancelOrder(brokerOrderId);
}
