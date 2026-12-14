// Client order IDs (spec Part 8.4; stop pattern from the Step 2 brief): ANCH-<tradeCode>-B / -S / -STP.
// A later attempt after a final refusal may add a numeric suffix (ARCHITECTURE 3.3): ANCH-T7-B-2.
import { ConfigError } from "@/lib/safety/errors";
import type { OrderRequest } from "./types";

export type OrderIdKind = "B" | "S" | "STP";
const KIND_OF: Record<OrderRequest["kind"], OrderIdKind> = { entry_buy: "B", exit_sell: "S", protective_stop: "STP" };
const ID_RE = /^ANCH-([A-Za-z0-9_]+)-(B|S|STP)(?:-(\d{1,2}))?$/;

export function clientOrderId(tradeCode: string, kind: OrderIdKind, attempt = 1): string {
  const id = `ANCH-${tradeCode}-${kind}${attempt > 1 ? `-${attempt}` : ""}`;
  if (!ID_RE.test(id)) throw new ConfigError("config", "Trade code may hold only letters, digits and underscores.", { code: "BAD_TRADE_CODE" });
  return id;
}

export function parseClientOrderId(id: string): { tradeCode: string; kind: OrderIdKind } | null {
  const m = ID_RE.exec(id);
  return m ? { tradeCode: m[1], kind: m[2] as OrderIdKind } : null;
}

/** The ID must be ours and its suffix must match the order kind (a buy cannot carry an -S ID). */
export function assertIdMatchesKind(order: Pick<OrderRequest, "kind" | "clientOrderId">): void {
  if (parseClientOrderId(order.clientOrderId)?.kind !== KIND_OF[order.kind]) {
    throw new ConfigError("safety", `Client order ID does not match the order kind ${order.kind}.`, { code: "BAD_CLIENT_ORDER_ID" });
  }
}
