// decide (ARCHITECTURE 14.3, E6): one stage per trigger, ratcheted on cycles.stage so a re-run never repeats finished work.
// sync -> collect -> extract (up to 4 slots) -> shortlist -> plan -> ready | quiet | failed. The AI proposes; planEntries decides.
import { eq } from "drizzle-orm";
import { cycles } from "@/lib/db/schema";
import { collectStage, extractStage, type StageArgs, type StageDeps } from "@/lib/pipeline/stages";
import { proposeStage, shortlistStage } from "@/lib/pipeline/decide";
import { markPriorityUsed, priorityTickers } from "@/lib/email/confirm";
import { planEntries } from "@/lib/risk/plan";
import type { JobHandler } from "../context";
import type { JobResult } from "../types";
import { loadTradingEnv } from "../trading";

export const decideHandler: JobHandler = async (run, deps): Promise<JobResult> => {
  const { db, clock } = deps;
  const { rules, calendar } = await loadTradingEnv(deps);
  await db.insert(cycles).values({ trading_date: run.tradingDate, status: "running", stage: "sync", started_at: clock.now(), updated_at: clock.now() }).onConflictDoNothing();
  let [cy] = await db.select().from(cycles).where(eq(cycles.trading_date, run.tradingDate));
  const set = async (stage: typeof cy.stage, extra: Partial<typeof cy> = {}) => {
    await db.update(cycles).set({ stage, status: ["ready", "quiet", "failed"].includes(stage) ? stage : "running", updated_at: clock.now(), ...extra }).where(eq(cycles.id, cy.id));
    cy = { ...cy, stage, ...extra };
  };
  if (["ready", "quiet", "failed"].includes(cy.stage)) return { status: "skipped", reason: `cycle_${cy.stage}` };
  if (!run.isTradingDay) { await set("quiet", { quiet_reason: "market_closed" }); return { status: "succeeded", detail: { quiet: "market_closed" } }; }

  const prior = [...calendar].filter((d) => d.closeUtc < clock.now()).pop();
  const a: StageArgs = { cycleId: cy.id, tradingDate: run.tradingDate, llmRunId: `cycle-${cy.id}`, deadline: run.deadline, previousClose: prior?.closeUtc ?? new Date(clock.now().getTime() - 24 * 3600_000), isTradingDay: true };
  const sd: StageDeps = { db, llm: deps.llm, now: () => clock.now(), news: deps.news };
  const finalSlot = run.slot === "extract-4" || run.slot.startsWith("catchup");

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
};
