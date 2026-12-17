// Catch-up of missed jobs (ARCHITECTURE 6.5). Pure reads; the caller runs `runJob(job, slot)`.
// Never more than CATCHUP_SLOTS per job per day (loop cap). Time limits are UTC.
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { cycles, job_runs } from "@/lib/db/schema";
import { sweepTime, tradingDateNY } from "@/lib/market/calendar";
import type { TradingDay } from "@/lib/market/types";
import { CATCHUP_SLOTS, type JobName } from "./types";

const MIN = 60_000;
const at = (now: Date, hh: number, mm: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hh, mm));

export async function dueCatchups(db: Db, now: Date, calendar: TradingDay[]): Promise<{ job: JobName; slot: string }[]> {
  const date = tradingDateNY(now);
  const today = calendar.find((d) => d.date === date);
  if (!today) return [];
  const rows = await db.select({ job: job_runs.job_name, slot: job_runs.slot, status: job_runs.status })
    .from(job_runs).where(eq(job_runs.trading_date, date));
  const done = (j: string) => rows.some((r) => r.job === j && r.status === "succeeded");
  const running = (j: string) => rows.some((r) => r.job === j && r.status === "started");
  const out: { job: JobName; slot: string }[] = [];
  const add = (job: JobName) => {
    if (done(job) || running(job)) return;
    const slot = CATCHUP_SLOTS.find((s) => !rows.some((r) => r.job === job && r.slot === s));
    if (slot) out.push({ job, slot });
  };
  const t = now.getTime();

  // decide: the 10 scheduled triggers end at 13:15; allowed until 14:15
  if (t >= at(now, 13, 20).getTime() && t <= at(now, 14, 15).getTime()) {
    const [c] = await db.select({ stage: cycles.stage }).from(cycles).where(and(eq(cycles.trading_date, date), eq(cycles.round, 1)));
    if (!c || !["ready", "quiet", "failed"].includes(c.stage)) add("decide");
  }
  // send-report: from 13:35; after 14:25 it is sent anyway and marked late (the runner sets `late`)
  if (t >= at(now, 13, 35).getTime()) add("send-report");
  // execute: from 10 min after the open until open + 2 h
  if (t >= today.openUtc.getTime() + 10 * MIN && t <= today.openUtc.getTime() + 120 * MIN) add("execute");
  // sweep: 10 min after its time until the close
  if (t >= sweepTime(calendar, date).getTime() + 10 * MIN && t < today.closeUtc.getTime()) add("sweep");
  // postclose of the previous trading day, if the system ran that day (decide runs before the new cycle)
  const prev = [...calendar].reverse().find((d) => d.date < date);
  if (prev && t < today.openUtc.getTime()) {
    const prevRows = await db.select({ job: job_runs.job_name, status: job_runs.status }).from(job_runs)
      .where(and(eq(job_runs.trading_date, prev.date), inArray(job_runs.job_name, ["execute", "postclose"])));
    if (prevRows.some((r) => r.job === "execute") && !prevRows.some((r) => r.job === "postclose" && r.status === "succeeded")) add("postclose");
  }
  return out;
}
