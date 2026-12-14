// Allowed state moves (docs/ARCHITECTURE.md 5.1 to 5.3, 13.3). Anything not listed is refused.
import type { ConfirmationStatus, JobStatus, TradeStatus } from "./types";
import type { RowOf, Machine, StateOf } from "./types";

export interface Edge<M extends Machine> {
  from: StateOf<M>;
  to: StateOf<M>;
  guard?: (row: RowOf<M>) => string | null; // null = allowed, text = why not
}

export const MAX_REMINDERS = 8;
export const MAX_ROUNDS = 5;

const t = (from: TradeStatus, to: TradeStatus): Edge<"trade"> => ({ from, to });
const c = (from: ConfirmationStatus, to: ConfirmationStatus): Edge<"confirmation"> => ({ from, to });
const j = (from: JobStatus, to: JobStatus): Edge<"job"> => ({ from, to });

export const TRANSITIONS: { [M in Machine]: readonly Edge<M>[] } = {
  trade: [
    t("planned", "submitted"), t("planned", "cancelled"), t("planned", "rejected"),
    t("submitted", "open"), t("submitted", "rejected"), t("submitted", "cancelled"),
    t("open", "closing"), t("open", "closed"), t("closing", "closed"),
  ],
  confirmation: [
    {
      from: "pending", to: "pending", // reminder or follow-up question; the caller's patch bumps the counter
      guard: (r) =>
        r.reminder_count >= MAX_REMINDERS ? `reminder_count ${r.reminder_count} >= ${MAX_REMINDERS}`
        : r.rounds >= MAX_ROUNDS ? `rounds ${r.rounds} >= ${MAX_ROUNDS}` : null,
    },
    c("pending", "accepted"), c("pending", "declined"), c("pending", "superseded"), c("pending", "expired"),
  ],
  job: [j("started", "succeeded"), j("started", "skipped"), j("started", "failed")],
};

/** Initial states allowed for (new) rows. */
export const INITIAL: { [M in Machine]: readonly StateOf<M>[] } = {
  trade: ["planned"], confirmation: ["pending"], job: ["started"],
};
