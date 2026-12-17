// Lease via job_runs (ARCHITECTURE 14.0 E1): the lowest-id `started` run in the group, younger than
// STALE_RUN_MS, holds the lease. Two concurrent claimers read the same rows, so exactly one wins.
import { and, asc, eq, gt, inArray, like, or } from "drizzle-orm";
import { job_runs } from "@/lib/db/schema";
import type { DbOrTx } from "@/lib/state/types";
import { ORDER_PLACING_JOBS, STALE_RUN_MS, type JobName } from "./types";

export type LeaseGroup = "trading" | "email" | "plan" | "none";

export function leaseGroupOf(name: JobName, slot: string): LeaseGroup {
  if (ORDER_PLACING_JOBS.includes(name)) return "trading";
  if (name === "email-intake" || (name === "decide" && slot === "sync")) return "email";
  if (name === "decide-intraday" && slot.endsWith("-plan")) return "plan"; // two overlapping plan stages must not both save trades
  return "none";
}

/** Run filter for one group. */
function groupFilter(group: Exclude<LeaseGroup, "none">) {
  if (group === "plan") return and(eq(job_runs.job_name, "decide-intraday"), like(job_runs.slot, "%-plan"));
  if (group === "trading") return inArray(job_runs.job_name, [...ORDER_PLACING_JOBS]);
  return or(eq(job_runs.job_name, "email-intake"), and(eq(job_runs.job_name, "decide"), eq(job_runs.slot, "sync")));
}

export async function holdsLease(db: DbOrTx, group: LeaseGroup, runId: number, now: Date): Promise<boolean> {
  if (group === "none") return true;
  const [first] = await db.select({ id: job_runs.id }).from(job_runs)
    .where(and(eq(job_runs.status, "started"), gt(job_runs.started_at, new Date(now.getTime() - STALE_RUN_MS)), groupFilter(group)))
    .orderBy(asc(job_runs.id)).limit(1);
  return first?.id === runId;
}
