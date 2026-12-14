// Job run claim (docs/ARCHITECTURE.md 5.3): the UNIQUE (job_name, trading_date, slot) row is the lock.
import { and, eq, lt } from "drizzle-orm";
import { job_runs, state_transitions } from "@/lib/db/schema";
import { transition } from "./transition";
import type { DbOrTx } from "./types";

export const JOB_TIMEOUT_MS = 6 * 60_000;

export type ClaimResult = { claimed: true; runId: number } | { claimed: false };

/** Inserts the `started` row. A duplicate (already claimed) returns claimed:false: the caller replies 200 and stops. */
export async function claimJobRun(
  db: DbOrTx, k: { jobName: string; tradingDate: string; slot?: string; at: Date },
): Promise<ClaimResult> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (db as any).transaction(async (tx: any) => {
    const [row] = await tx.insert(job_runs)
      .values({ job_name: k.jobName, trading_date: k.tradingDate, slot: k.slot ?? "main", status: "started", started_at: k.at })
      .onConflictDoNothing().returning({ id: job_runs.id });
    if (!row) return { claimed: false } as const;
    await tx.insert(state_transitions).values({ machine: "job", entity_id: row.id, from_state: null, to_state: "started", reason: "claimed", at: k.at });
    return { claimed: true, runId: row.id as number } as const;
  });
}

export async function finishJobRun(
  db: DbOrTx, runId: number, to: "succeeded" | "failed" | "skipped",
  o: { reason: string; at: Date; error?: string; detail?: unknown },
) {
  return transition(db, "job", runId, to, {
    from: "started", reason: o.reason, at: o.at,
    patch: { finished_at: o.at, error: o.error ?? null, ...(o.detail === undefined ? {} : { detail: o.detail }) },
  });
}

/** Marks `started` rows older than 6 minutes as failed (timed_out). Returns the ids. */
export async function failTimedOutRuns(db: DbOrTx, now: Date): Promise<number[]> {
  const stale = await db.select({ id: job_runs.id }).from(job_runs)
    .where(and(eq(job_runs.status, "started"), lt(job_runs.started_at, new Date(now.getTime() - JOB_TIMEOUT_MS))));
  const done: number[] = [];
  for (const { id } of stale) {
    try { await finishJobRun(db, id, "failed", { reason: "timed_out", at: now, error: "timed_out" }); done.push(id); }
    catch { /* finished meanwhile: fine */ }
  }
  return done;
}
