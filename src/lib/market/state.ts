// Market state for callers that must never guess (spec Part 7.2, T-CLK-05): a failed clock read is "unknown",
// and callers treat "unknown" as "do not buy". An earlier "open" answer is never reused.
import type { BrokerAdapter } from "@/lib/broker/types";

export type MarketState = "open" | "closed" | "unknown";

export async function marketState(broker: Pick<BrokerAdapter, "getClock">): Promise<MarketState> {
  try {
    return (await broker.getClock()).isOpen ? "open" : "closed";
  } catch {
    return "unknown"; // the adapter has already retried
  }
}
