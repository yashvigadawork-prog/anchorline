// Job runner (ARCHITECTURE 14.2, 6.1): claim, lease, reconcile, handler, finish. executeClaimed never throws.
import { and, eq } from "drizzle-orm";
import { reconcile } from "@/lib/broker/reconcile";
import { redact } from "@/lib/config/env";
import { job_runs } from "@/lib/db/schema";
import type { Db } from "@/lib/db/client";
import { tradingDateNY } from "@/lib/market/calendar";
import { claimJobRun, failTimedOutRuns, finishJobRun } from "@/lib/state/jobs";
import { queueAlert } from "./alerts";
import type { JobDeps, JobRun } from "./context";
import { holdsLease, leaseGroupOf } from "./lease";
import { roundBlocked } from "./handlers/decide";
import { JOB_HANDLERS } from "./registry";
import { CATCHUP_SLOTS, DECIDE_STAGES, MONITOR_SLOTS, STAGE_BUDGET_MS, roundOfSlot, roundSlot, type JobName, type JobResult } from "./types";

type Claimed = Omit<JobRun, "recon" | "deadline">;

/** Scheduled UTC time of the fixed jobs (spec 7.2). Slot = the third part of the job_runs unique key. */
const FIXED_SLOTS: Partial<Record<JobName, string>> = {
  "send-report": "1330", execute: "1435", sweep: "2030", "final-check": "2052", postclose: "2115",
};
const LATE_AFTER_MS = 10 * 60_000;
/** email-intake only sends mail and reads the inbox; send-report reads the database: neither needs the broker (deviation from E2, reported). */
const NO_RECONCILE: readonly JobName[] = ["email-intake", "send-report"];

const hhmmOf = (at: Date) => `${String(at.getUTCHours()).padStart(2, "0")}${String(at.getUTCMinutes()).padStart(2, "0")}`;

/** Extra rounds allowed by INTRADAY_ROUNDS: round numbers 2 .. 1 + n. */
export async function resolveSlot(name: JobName, now: Date, db: Db, intradayRounds = 0): Promise<string> {
  const hhmm = hhmmOf(now);
  if (name === "decide-intraday") { // the first round that still has an unused stage slot
    const used = await db.select({ slot: job_runs.slot }).from(job_runs)
      .where(and(eq(job_runs.job_name, name), eq(job_runs.trading_date, tradingDateNY(now))));
    const taken = new Set(used.map((r) => r.slot));
    for (let r = 2; r <= 1 + intradayRounds; r++) {
      const free = DECIDE_STAGES.find((s) => !taken.has(roundSlot(r, s)));
      if (free) return roundSlot(r, free);
    }
    return "done";
  }
  if (name === "email-intake") return hhmmOf(new Date(Math.floor(now.getTime() / 300_000) * 300_000));
  if (name === "monitor") return [...MONITOR_SLOTS].reverse().find((s) => s <= hhmm) ?? `pre-${hhmm}`;
  if (name !== "decide") return FIXED_SLOTS[name] ?? "main";
  const used = await db.select({ slot: job_runs.slot }).from(job_runs)
    .where(and(eq(job_runs.job_name, "decide"), eq(job_runs.trading_date, tradingDateNY(now))));
  const taken = new Set(used.map((r) => r.slot));
  return [...DECIDE_STAGES, ...CATCHUP_SLOTS].find((s) => !taken.has(s)) ?? "done";
}

const isLate = (name: JobName, slot: string, now: Date): boolean => {
  if (slot.startsWith("catchup")) return true;
  const fixed = FIXED_SLOTS[name];
  if (!fixed || slot !== fixed) return false;
  const [h, m] = [Number(fixed.slice(0, 2)), Number(fixed.slice(2))];
  const sched = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h, m);
  return now.getTime() - sched > LATE_AFTER_MS;
};

export async function claimJob(name: JobName, slot: string | undefined, deps: JobDeps): Promise<{ claimed: true; run: Claimed } | { claimed: false }> {
  const now = deps.clock.now();
  const tradingDate = tradingDateNY(now);
  const useSlot = slot ?? (await resolveSlot(name, now, deps.db, deps.env.INTRADAY_ROUNDS));
  if (name === "decide-intraday" && slot === undefined) { // a trigger that cannot start a round must not use up one of its stage slots
    const round = roundOfSlot(useSlot);
    if (round !== null && (await roundBlocked(deps, tradingDate, round))) return { claimed: false };
  }
  const c = await claimJobRun(deps.db, { jobName: name, tradingDate, slot: useSlot, at: now });
  if (!c.claimed) return { claimed: false };
  let isTradingDay = false;
  try {
    isTradingDay = (await deps.broker.getCalendar(tradingDate, tradingDate)).some((d) => d.date === tradingDate);
  } catch (err) {
    if (name !== "email-intake") { // email-intake runs every day and does not need the calendar
      await finishJobRun(deps.db, c.runId, "failed", { reason: "calendar_unavailable", at: deps.clock.now(), error: "calendar_unavailable" });
      await queueAlert(deps.db, { key: `calendar-${name}`, subject: "Trading calendar unavailable", text: `Job ${name} could not read the calendar.`, at: now });
      throw err;
    }
  }
  return { claimed: true, run: { runId: c.runId, jobName: name, tradingDate, slot: useSlot, late: isLate(name, useSlot, now), startedAt: now, isTradingDay } };
}

export async function executeClaimed(run: Claimed, deps: JobDeps): Promise<JobResult> {
  const { db, clock } = deps;
  const finish = async (r: JobResult): Promise<JobResult> => {
    try {
      await finishJobRun(db, run.runId, r.status, { reason: r.reason ?? r.status, at: clock.now(), error: r.status === "failed" ? r.reason : undefined, detail: r.detail });
    } catch (err) {
      console.error(JSON.stringify({ event: "finish_job_failed", runId: run.runId, error: err instanceof Error ? err.name : "unknown" }));
    }
    return r;
  };
  try {
    await failTimedOutRuns(db, clock.now());
    if (!run.isTradingDay && run.jobName !== "email-intake") return await finish({ status: "skipped", reason: "not_trading_day" });
    if (!(await holdsLease(db, leaseGroupOf(run.jobName, run.slot), run.runId, clock.now()))) return await finish({ status: "skipped", reason: "lease_busy" });
    let recon: JobRun["recon"] = null;
    if (!NO_RECONCILE.includes(run.jobName)) {
      const r = await reconcile({ broker: deps.broker, db, clock }).catch(() => null);
      if (r?.status === "fresh") recon = r;
      else await queueAlert(db, { key: "reconcile-stale", subject: "Broker data could not be refreshed", text: `Job ${run.jobName}: no new buys; exits use last good data.`, at: clock.now() });
    }
    const full: JobRun = { ...run, recon, deadline: new Date(run.startedAt.getTime() + STAGE_BUDGET_MS) };
    return await finish(await JOB_HANDLERS[run.jobName](full, deps));
  } catch (err) {
    const msg = redact(err instanceof Error ? `${err.name}: ${err.message}` : "unknown error").slice(0, 300);
    await queueAlert(db, { key: `job-failed-${run.jobName}`, subject: `Job ${run.jobName} failed`, text: msg, at: clock.now() });
    return finish({ status: "failed", reason: msg });
  }
}

export async function runJob(name: JobName, slot: string | undefined, deps: JobDeps): Promise<JobResult | { duplicate: true }> {
  const c = await claimJob(name, slot, deps);
  return c.claimed ? executeClaimed(c.run, deps) : { duplicate: true };
}
