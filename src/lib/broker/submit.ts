// The irreversible line (spec Part 7.6, 7.7): an order sent cannot be unsent. After a lost reply the
// system looks the order up by its client order ID and sends again only if it does not exist.
// This module takes a GatedOrder, so only the single order gate (Step 3) can hold one to pass in.
import { backoffDelayMs, BUY_SUBMIT_MAX_ATTEMPTS, RETRY_POLICIES } from "@/lib/jobs/retry";
import type { Clock } from "@/lib/market/types";
import {
  AppError, errorFromHttpStatus, OrderOutcomeUnknownError, type BrokerAdapter, type BrokerOrder, type GatedOrder, type Service,
} from "./types";

export const DUPLICATE_CLIENT_ORDER_ID = "ALPACA_DUPLICATE_CLIENT_ORDER_ID";

/**
 * Error for a failed order submit by HTTP status. A 4xx other than 429 is a definite refusal. A timeout or 5xx may
 * have taken effect, so it becomes OrderOutcomeUnknownError (never retried blindly). 429 is "too busy".
 */
export function orderSubmitError(service: Service, status: number, code?: string) {
  if (status === 408 || status >= 500) {
    return new OrderOutcomeUnknownError(service, `${service} order reply was an error (HTTP ${status}); the order may exist.`, {
      code: `${service.toUpperCase()}_ORDER_OUTCOME_UNKNOWN`, safeDetail: { httpStatus: status },
    });
  }
  return errorFromHttpStatus(service, status, { code });
}

export interface SubmitOptions {
  clock: Clock;
  /** Called before every real send, so the order breaker can count attempts (Part 7.5 item 2). */
  onSend?: (clientOrderId: string, attempt: number) => void | Promise<void>;
  random?: () => number;
}

/**
 * Sends the order. Buys: at most 3 sends. Exits and stops: at most 4 sends in one run (7.7).
 * Returns the broker's order (sent now, or found by lookup). A permanent refusal is thrown at once.
 * Throws OrderOutcomeUnknownError if the lookup itself fails, so the caller must not send again.
 */
export async function submitWithLookup(broker: BrokerAdapter, order: GatedOrder, opts: SubmitOptions): Promise<BrokerOrder> {
  const maxSends = order.kind === "entry_buy" ? BUY_SUBMIT_MAX_ATTEMPTS : RETRY_POLICIES.exitSubmit.maxAttempts;
  for (let attempt = 1; ; attempt++) {
    await opts.onSend?.(order.clientOrderId, attempt);
    try {
      return await broker.placeOrder(order);
    } catch (err) {
      if (!(err instanceof AppError) || err.retryClass === "permanent") throw err;
      let found: BrokerOrder | null;
      try {
        found = await broker.getOrderByClientId(order.clientOrderId); // already retried inside the adapter
      } catch (lookupErr) {
        throw new OrderOutcomeUnknownError("alpaca", "Order reply lost and the lookup also failed. Do not send again.", {
          code: "ALPACA_ORDER_OUTCOME_UNKNOWN", cause: lookupErr,
        });
      }
      if (found) return found; // it arrived: never send a second one
      if (attempt >= maxSends) throw err; // all sends confirmed missing
      await opts.clock.sleep(backoffDelayMs(RETRY_POLICIES.exitSubmit, attempt, opts.random));
    }
  }
}
