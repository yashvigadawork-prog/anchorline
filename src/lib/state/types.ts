import type { Db } from "@/lib/db/client";
import type {
  CONFIRMATION_STATUSES, JOB_STATUSES, TRADE_STATUSES, job_runs, pending_confirmations, trades,
} from "@/lib/db/schema";

export type TradeStatus = (typeof TRADE_STATUSES)[number];
export type ConfirmationStatus = (typeof CONFIRMATION_STATUSES)[number];
export type JobStatus = (typeof JOB_STATUSES)[number];

export type Machine = "trade" | "confirmation" | "job";
export type StateOf<M extends Machine> = M extends "trade" ? TradeStatus
  : M extends "confirmation" ? ConfirmationStatus : JobStatus;
export type RowOf<M extends Machine> = M extends "trade" ? typeof trades.$inferSelect
  : M extends "confirmation" ? typeof pending_confirmations.$inferSelect : typeof job_runs.$inferSelect;
export type Patch<M extends Machine> = Partial<Omit<RowOf<M>, "id" | "status">>;

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbOrTx = Db | Tx;
