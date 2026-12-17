// Job names, slots and results (spec Part 7.2, 7.6; docs/ARCHITECTURE.md sections 5.3 and 6).
import type { JOB_STATUSES } from "@/lib/db/schema";

export const JOB_NAMES = [
  "email-intake", "decide", "decide-intraday", "send-report", "execute", "monitor", "sweep", "final-check", "postclose",
] as const;
export type JobName = (typeof JOB_NAMES)[number];

/** Jobs that may place orders. They share one `trading` lease, so two never overlap (ARCHITECTURE 6.2). */
export const ORDER_PLACING_JOBS: readonly JobName[] = ["execute", "monitor", "sweep", "final-check"];

/** job_runs.status: started, then succeeded, failed or skipped. */
export type JobStatus = (typeof JOB_STATUSES)[number];
export type JobOutcome = Exclude<JobStatus, "started">;

/** `decide` is split into resumable stages; each trigger runs the next unfinished one (ARCHITECTURE 6.4). */
export const DECIDE_STAGES = ["sync", "collect", "extract-1", "extract-2", "extract-3", "extract-4", "shortlist", "plan"] as const;
export type DecideStage = (typeof DECIDE_STAGES)[number];

/** In-session rounds (INTRADAY_ROUNDS): slot "r<round>-<stage>", for example "r2-sync". Round 1 is the evening `decide`. */
export const roundSlot = (round: number, stage: string) => `r${round}-${stage}`;
export const roundOfSlot = (slot: string): number | null => { const m = /^r([2-5])-/.exec(slot); return m ? Number(m[1]) : null; };

/** Catch-up runs use new slots; never more than 3 per job per day (loop cap). */
export const CATCHUP_SLOTS = ["catchup-1", "catchup-2", "catchup-3"] as const;

/** Monitor slots, UTC "HHMM": every 15 min from 14:45 to 20:45 (25 runs). */
export const MONITOR_SLOTS: readonly string[] = Array.from({ length: 25 }, (_, i) => {
  const m = 14 * 60 + 45 + i * 15;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}${String(m % 60).padStart(2, "0")}`;
});

/**
 * Slot = third part of the job_runs unique key (job_name, trading_date, slot).
 * Fixed jobs: scheduled UTC time "HHMM" (execute "1435"); monitor: MONITOR_SLOTS; decide: a DecideStage;
 * email-intake: its 5-minute bucket "HHMM" on the UTC calendar date; catch-up: CATCHUP_SLOTS; ad hoc monitor: "adhoc-<n>".
 */
export type JobSlot = string;

export interface JobResult {
  status: JobOutcome;
  reason?: string; // required for skipped and failed: e.g. "not_trading_day", "lease_busy", "timed_out"
  detail?: Record<string, string | number | boolean>; // no secrets, no full email addresses
}

/** Function life and stage budget (Vercel Hobby 300 s; ARCHITECTURE 6.1, 6.4). */
export const MAX_DURATION_S = 300;
export const STAGE_BUDGET_MS = 240_000;
/** A run still `started` this long after start was killed; the next trigger marks it failed (`timed_out`). */
export const STALE_RUN_MS = 6 * 60_000;
