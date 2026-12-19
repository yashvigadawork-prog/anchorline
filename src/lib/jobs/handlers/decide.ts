// decide (ARCHITECTURE 14.3, E6): one stage per trigger, ratcheted on cycles.stage so a re-run never repeats finished work.
// sync -> collect -> extract (up to 4 slots) -> shortlist -> plan -> ready | quiet | failed. The AI proposes; planEntries decides.
import { and, eq } from "drizzle-orm";
import { cycles } from "@/lib/db/schema";
import { collectStage, extractStage, type StageArgs, type StageDeps } from "@/lib/pipeline/stages";
import { proposeStage, shortlistStage } from "@/lib/pipeline/decide";
import { markPriorityUsed, priorityTickers } from "@/lib/email/confirm";
import { planEntries } from "@/lib/risk/plan";
import type { JobHandler } from "../context";
import { roundOfSlot, type JobResult } from "../types";
import { loadTradingEnv } from "../trading";

/** An in-session round starts only inside the session and never in the last 90 minutes (buys stop 90 minutes before the close, R02). */
export const INTRADAY_START_BEFORE_CLOSE_MS = 120 * 60_000;
/** On the last pilot day everything is sold at the close, so rounds stop earlier. */
export const LAST_DAY_START_BEFORE_CLOSE_MS = 3 * 3_600_000;

export const decideHandler: JobHandler = (run, deps) => runCycle(run, deps, 1);

/** decide-intraday: the same stages as `decide`, for round 2 and up. Off unless INTRADAY_ROUNDS is 1 or more. */
export const decideIntradayHandler: JobHandler = async (run, deps) => {
  const round = roundOfSlot(run.slot);
  if (round === null || round < 2 || round > 1 + deps.env.INTRADAY_ROUNDS) return { status: "skipped", reason: "rounds_off" };
  return runCycle(run, deps, round);
};

/** Why a new in-session round may not start now, or null. A round that already has its cycle row always carries on. */
export async function roundBlocked(deps: Parameters<JobHandler>[1], tradingDate: string, round: number): Promise<string | null> {
  const { db, clock } = deps;
  const { calendar } = await loadTradingEnv(deps);
  const [exists] = await db.select({ id: cycles.id }).from(cycles).where(and(eq(cycles.trading_date, tradingDate), eq(cycles.round, round)));
  if (exists) return null;
  const day = calendar.find((x) => x.date === tradingDate);
  const cutoff = tradingDate === deps.env.PILOT_END_DATE ? LAST_DAY_START_BEFORE_CLOSE_MS : INTRADAY_START_BEFORE_CLOSE_MS;
  const now = clock.now().getTime();
  if (!day || now < day.openUtc.getTime() || now > day.closeUtc.getTime() - cutoff) return "outside_round_window";
  const [before] = await db.select({ stage: cycles.stage }).from(cycles).where(and(eq(cycles.trading_date, tradingDate), eq(cycles.round, round - 1)));
  if (round > 2 && before && !["ready", "quiet", "failed"].includes(before.stage)) return "previous_round_running";
  return null;
}

async function runCycle(run: Parameters<JobHandler>[0], deps: Parameters<JobHandler>[1], round: number): Promise<JobResult> {
  const { db, clock } = deps;
  const { rules, calendar } = await loadTradingEnv(deps);
  const where = and(eq(cycles.trading_date, run.tradingDate), eq(cycles.round, round));
  if (round > 1) { // a new in-session round must start inside the window; one already started carries on
    const blocked = await roundBlocked(deps, run.tradingDate, round);
    if (blocked) return { status: "skipped", reason: blocked };
  }
  await db.insert(cycles).values({ trading_date: run.tradingDate, round, status: "running", stage: "sync", started_at: clock.now(), updated_at: clock.now() }).onConflictDoNothing();
  let [cy] = await db.select().from(cycles).where(where);
  const set = async (stage: typeof cy.stage, extra: Partial<typeof cy> = {}) => {
    await db.update(cycles).set({ stage, status: ["ready", "quiet", "failed"].includes(stage) ? stage : "running", updated_at: clock.now(), ...extra }).where(eq(cycles.id, cy.id));
    cy = { ...cy, stage, ...extra };
  };
  if (["ready", "quiet", "failed"].includes(cy.stage)) return { status: "skipped", reason: `cycle_${cy.stage}` };
  if (!run.isTradingDay) { await set("quiet", { quiet_reason: "market_closed" }); return { status: "succeeded", detail: { quiet: "market_closed" } }; }

  const prior = [...calendar].filter((d) => d.closeUtc < clock.now()).pop();
  const a: StageArgs = { cycleId: cy.id, tradingDate: run.tradingDate, llmRunId: `cycle-${cy.id}`, deadline: run.deadline, previousClose: prior?.closeUtc ?? new Date(clock.now().getTime() - 24 * 3600_000), isTradingDay: true, onlyNew: round > 1 };
  const sd: StageDeps = { db, llm: deps.llm, now: () => clock.now(), news: deps.news, secUserAgent: deps.env.SEC_USER_AGENT };
  const finalSlot = run.slot.endsWith("extract-4") || run.slot.startsWith("catchup");

  if (cy.stage === "sync") { await set("collect"); }
  if (cy.stage === "collect") {
    const o = await collectStage(a, sd);
    if (o.status === "quiet") { await set("quiet", { quiet_reason: o.reason }); return { status: "succeeded", detail: { quiet: o.reason } }; }
    await set("extract");
    return { status: "succeeded", detail: { stage: "collect" } };
  }
  if (cy.stage === "extract") {
    const o = await extractStage(a, sd, finalSlot);
    if (o.status === "failed") { await set("failed", { quiet_reason: o.reason }); return { status: "succeeded", detail: { failed: o.reason } }; }
    if (o.status === "more") return { status: "succeeded", detail: { stage: "extract", left: o.left } };
    await set("shortlist");
    return { status: "succeeded", detail: { stage: "extract" } };
  }
  if (cy.stage === "shortlist") {
    const prio = await priorityTickers(db);
    const r = await shortlistStage(run, deps, cy.id, rules, calendar, a.previousClose, prio.map((x) => x.ticker));
    await markPriorityUsed(db, prio.map((x) => x.id), cy.id);
    if (r.count === 0) { await set("quiet", { quiet_reason: "no_candidates" }); return { status: "succeeded", detail: { quiet: "no_candidates" } }; }
    await set("plan");
    return { status: "succeeded", detail: { stage: "shortlist", candidates: r.count } };
  }
  // plan
  const p = await proposeStage(run, deps, cy.id, rules, calendar);
  if (p.aiFailed) { await set("failed", { quiet_reason: "ai_unavailable", notes: p.daySummary }); return { status: "succeeded", detail: { failed: "ai_unavailable" } }; }
  const res = await planEntries({ db, broker: deps.broker, clock, env: deps.env, brakes: deps.brakes }, { cycleId: cy.id, entries: p.entries, rules, recon: run.recon });
  if (res.planned.length === 0) await set("quiet", { quiet_reason: p.entries.length ? "all_refused_by_risk" : "no_entries_proposed", notes: p.daySummary });
  else await set("ready", { notes: p.daySummary });
  return { status: "succeeded", detail: { stage: "plan", proposed: p.entries.length, planned: res.planned.length } };
}
