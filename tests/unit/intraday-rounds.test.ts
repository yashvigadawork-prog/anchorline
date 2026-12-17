// In-session planning rounds (INTRADAY_ROUNDS): slots, gates, a second round that reads only new news, and a late buy.
import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { reconcile } from "@/lib/broker/reconcile";
import { SimBroker } from "@/lib/broker/sim";
import { readBrakes, type Env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { seed } from "@/lib/db/seed";
import { createFakeClock } from "@/lib/market/clock";
import { toTradingDay } from "@/lib/market/calendar";
import type { JobDeps, JobRun } from "@/lib/jobs/context";
import { decideHandler, decideIntradayHandler } from "@/lib/jobs/handlers/decide";
import { executeHandler } from "@/lib/jobs/handlers/execute";
import { claimJob, resolveSlot } from "@/lib/jobs/runner";
import { leaseGroupOf } from "@/lib/jobs/lease";
import { getCycles } from "@/lib/dashboard/queries";
import { claimJobRun } from "@/lib/state/jobs";
import { roundOfSlot, roundSlot, DECIDE_STAGES } from "@/lib/jobs/types";
import { canonicalUrl } from "@/lib/news/text";
import { createWithState } from "@/lib/state/transition";
import type { LlmClient } from "@/lib/llm/types";
import { freshDb } from "./_db-test-utils";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const DAYS = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"].map((date) => toTradingDay({ date, open: "09:30", close: "16:00" }));
const BR = { AI_DAILY_BUDGET_USD: "4", AI_TOTAL_BUDGET_USD: "20", MAX_LLM_CALLS_PER_RUN: "300", MAX_ORDERS_PER_DAY: "100" };

async function world(over: Partial<Env> = {}, at = "2026-12-15T12:30:00Z") {
  const { db: raw } = await freshDb();
  const db = raw as unknown as Db;
  const clock = createFakeClock(new Date(at));
  await seed(db, clock);
  const broker = new SimBroker({ clock, calendar: DAYS, prices: { AAPL: 100, MSFT: 100, SPY: 500 } });
  const bars = (px: number) => Array.from({ length: 25 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, "0")}`, open: px, high: px, low: px, close: px, volume: 1_000_000 }));
  for (const t of ["AAPL", "MSFT"]) broker.setDailyBars(t, bars(100));
  broker.setDailyBars("SPY", bars(500));
  const env = { ALPACA_BASE_URL: "https://paper-api.alpaca.markets", TRADING_ENABLED: true, DRY_RUN: false, SIMULATION_MODE: true, PILOT_END_DATE: "2026-12-18", CLOSE_ALL_AT_PILOT_END: true, INTRADAY_ROUNDS: 2, ...over } as Env;
  const deps = { db, broker, clock, env, brakes: readBrakes(BR), llm: null, mailer: null, news: { primaries: [], fallbacks: [] } } as JobDeps;
  const run = async (name: JobRun["jobName"], slot: string): Promise<JobRun> => {
    const recon = await reconcile({ broker, db, clock });
    const now = clock.now();
    return { runId: 1, jobName: name, tradingDate: now.toISOString().slice(0, 10), slot, late: false, startedAt: now, deadline: new Date(now.getTime() + 240_000), isTradingDay: true, recon: recon.status === "fresh" ? recon : null };
  };
  return { db, clock, broker, deps, run };
}

const item = (n: number, ticker: string, at: string) => ({ sourceId: "stub", externalId: String(n), url: `https://www.sec.gov/Archives/edgar/data/${n}/x.htm`, title: `${ticker} raises guidance`, publisher: "SEC", publishedAt: new Date(at), excerpt: `${ticker} raised full-year guidance.`, tickers: [ticker] });

/** The scripted AI reads the ticker from the headline and proposes exactly the candidate it is shown. */
const llm = (db: Db): LlmClient => ({
  async generateJson(req) {
    if (req.stage === "extract") {
      const ticker = /symbols="(\w+)"/.exec(req.input)?.[1] ?? "AAPL";
      return { ok: true, callId: "1", model: "m", costUsd: 0, data: { item_id: "1", is_tradeable_event: true, event_type: "guidance_change", primary_ticker: ticker, company_name: ticker, other_tickers: [], sector: "Technology", direction: "bullish", materiality: 5, surprise: 5, is_confirmed: true, novelty: "new", likely_priced_in: "low", expected_horizon_days: 2, summary: `${ticker} raises guidance`, key_facts: [], main_risk: "market falls", confidence: 0.9, not_tradeable_reason: null } as never };
    }
    const [call] = await db.insert(s.llm_calls).values({ stage: "decide", model: "m", status: "ok" }).returning();
    const id = /event_id="?(\d+)/.exec(req.input)?.[1] ?? "0";
    const [ev] = await db.select().from(s.events).where(eq(s.events.id, Number(id)));
    return { ok: true, callId: String(call.id), model: "m", costUsd: 0, data: { entries: [{ event_id: id, ticker: ev.ticker, conviction_tier: "A", thesis: "Raised guidance is new and material", why_not_priced_in: "Stock has not moved", expected_move_pct: [2, 5], exit_plan: "Sell at the deadline", main_risks: ["Market weakness"] }], exits: [], notable_skips: [], day_summary: "One strong candidate" } as never };
  },
});

describe("slots for in-session rounds", () => {
  it("names round slots and reads them back", () => {
    expect(roundSlot(2, "sync")).toBe("r2-sync");
    expect(roundOfSlot("r3-extract-1")).toBe(3);
    expect(roundOfSlot("sync")).toBeNull();
    expect(roundOfSlot("catchup-1")).toBeNull();
  });
  it("gives round 2 its stages in order, then round 3, then nothing; off means nothing", async () => {
    const w = await world();
    const now = w.clock.now();
    expect(await resolveSlot("decide-intraday", now, w.db, 0)).toBe("done");
    expect(await resolveSlot("decide-intraday", now, w.db, 2)).toBe("r2-sync");
    for (const st of DECIDE_STAGES) await claimJobRun(w.db, { jobName: "decide-intraday", tradingDate: "2026-12-15", slot: roundSlot(2, st), at: now });
    expect(await resolveSlot("decide-intraday", now, w.db, 2)).toBe("r3-sync");
    for (const st of DECIDE_STAGES) await claimJobRun(w.db, { jobName: "decide-intraday", tradingDate: "2026-12-15", slot: roundSlot(3, st), at: now });
    expect(await resolveSlot("decide-intraday", now, w.db, 2)).toBe("done");
    expect(await resolveSlot("decide-intraday", now, w.db, 3)).toBe("r4-sync");
  });
});

describe("round gates", () => {
  it("slot names r0 and r1 cannot run a cycle, even with the setting at 2", async () => {
    const w = await world({ INTRADAY_ROUNDS: 2 }, "2026-12-15T16:30:00Z");
    for (const slot of ["r0-sync", "r1-sync"]) expect(await decideIntradayHandler(await w.run("decide-intraday", slot), w.deps)).toMatchObject({ status: "skipped" });
    expect(await w.db.select().from(s.cycles)).toHaveLength(0);
  });
  it("a plan left over from an earlier day is cancelled, not bought on today's open", async () => {
    const w = await world({}, "2026-12-15T14:35:00Z");
    await w.db.insert(s.cycles).values({ trading_date: "2026-12-14", round: 2, status: "ready", stage: "ready" });
    const [cy] = await w.db.select().from(s.cycles);
    const [src] = await w.db.select().from(s.sources).limit(1);
    const [n] = await w.db.insert(s.news_items).values({ source_id: src.id, url: "https://sec.example/old", title: "t" }).returning();
    const [ev] = await w.db.insert(s.events).values({ news_item_id: n.id, ticker: "AAPL", event_type: "earnings", direction: "bullish", materiality: 4, surprise: 3, confirmed: true, novelty: "new", priced_in: "low", summary: "s", prompt_version: "1", model: "m", sector: "Technology" } as never).returning();
    const snap = { decisionPrice: 100, newsUrl: "https://sec.example/old", linkVerified: true, compliance: "not_needed", sector: "Technology", plannedQty: 10, plannedDollars: 1000 };
    await createWithState(w.db, "trade", { trade_code: "TOLD", ticker: "AAPL", conviction_tier: "A", quant_score: 70, primary_event_id: ev.id, supporting_event_ids: [], entry_reason: "old", trust_used: 0.9, risk_snapshot: snap, cycle_id: cy.id } as never, "planned", "test", w.clock.now());
    await executeHandler(await w.run("execute", "x"), w.deps);
    const [t] = await w.db.select().from(s.trades);
    expect(t.status).toBe("cancelled");
  });
  it("does nothing while INTRADAY_ROUNDS is 0 or the round number is above the setting", async () => {
    const w = await world({ INTRADAY_ROUNDS: 0 }, "2026-12-15T16:30:00Z");
    expect(await decideIntradayHandler(await w.run("decide-intraday", "r2-sync"), w.deps)).toMatchObject({ status: "skipped", reason: "rounds_off" });
    const w2 = await world({ INTRADAY_ROUNDS: 1 }, "2026-12-15T16:30:00Z");
    expect(await decideIntradayHandler(await w2.run("decide-intraday", "r3-sync"), w2.deps)).toMatchObject({ status: "skipped", reason: "rounds_off" });
    expect(await w.db.select().from(s.cycles)).toHaveLength(0);
  });
  it("does not start before the open or in the last 2 hours; the last pilot day stops 3 hours before the close", async () => {
    const before = await world({}, "2026-12-15T12:35:00Z");
    expect(await decideIntradayHandler(await before.run("decide-intraday", "r2-sync"), before.deps)).toMatchObject({ reason: "outside_round_window" });
    const late = await world({}, "2026-12-15T19:05:00Z"); // close 21:00, cutoff 19:00
    expect(await decideIntradayHandler(await late.run("decide-intraday", "r2-sync"), late.deps)).toMatchObject({ reason: "outside_round_window" });
    const ok = await world({}, "2026-12-15T18:55:00Z");
    expect((await decideIntradayHandler(await ok.run("decide-intraday", "r2-sync"), ok.deps)).status).toBe("succeeded");
    const lastDay = await world({}, "2026-12-18T18:05:00Z"); // PILOT_END_DATE: cutoff 18:00
    expect(await decideIntradayHandler(await lastDay.run("decide-intraday", "r2-sync"), lastDay.deps)).toMatchObject({ reason: "outside_round_window" });
  });
});

describe("a second round reads only new news, and its buy can go later in the session", () => {
  it("round 1 plans AAPL; round 2 plans MSFT from the new item only; the round 2 buy is sent at 16:50 UTC while the stale evening plan is cancelled", async () => {
    const w = await world();
    w.deps.llm = llm(w.db);
    const items = [item(1, "AAPL", "2026-12-15T11:00:00Z")];
    w.deps.news = { primaries: [{ id: "stub", tier: 1, fetchSince: async () => ({ status: "ok", items }) }], fallbacks: [] } as never;
    for (const x of ["https://www.sec.gov/Archives/edgar/data/1/x.htm", "https://www.sec.gov/Archives/edgar/data/2/x.htm"]) {
      await w.db.insert(s.fetch_cache).values({ url: canonicalUrl(x)!, method: "plain", status: "ok", reason: "ok", content_hash: "h", excerpt: x.endsWith("/1/x.htm") ? "AAPL announces raised guidance" : "MSFT announces raised guidance", fetched_at: w.clock.now() } as never);
    }
    for (const slot of ["sync", "extract-1", "shortlist", "plan"]) await decideHandler(await w.run("decide", slot), w.deps);
    const [c1] = await w.db.select().from(s.cycles).where(eq(s.cycles.round, 1));
    expect(c1.stage).toBe("ready");

    // 16:30 UTC: the old item is still in the feed, and one new item has arrived
    w.clock.set(new Date("2026-12-15T16:30:00Z"));
    items.push(item(2, "MSFT", "2026-12-15T16:10:00Z"));
    for (const slot of ["r2-sync", "r2-extract-1", "r2-shortlist", "r2-plan"]) {
      const r = await decideIntradayHandler(await w.run("decide-intraday", slot), w.deps);
      expect(r.status, `${slot}: ${JSON.stringify(r)}`).toBe("succeeded");
    }
    const cycles = await w.db.select().from(s.cycles);
    const c2 = cycles.find((c) => c.round === 2)!;
    expect(c2.stage).toBe("ready");
    const owned = await w.db.select().from(s.news_items);
    expect(owned.find((n) => n.url.includes("/1/"))!.cycle_id).toBe(c1.id); // not taken over by round 2
    expect(owned.find((n) => n.url.includes("/2/"))!.cycle_id).toBe(c2.id);
    const trades = await w.db.select().from(s.trades).orderBy(s.trades.id);
    expect(trades.map((t) => [t.ticker, t.trade_code, t.status, t.cycle_id])).toEqual([["AAPL", "T20261215_1", "planned", c1.id], ["MSFT", "T20261215_2", "planned", c2.id]]);

    // 16:50 UTC = open + 140 min: the evening plan is stale, the round 2 plan is not and is inside its later buy window
    w.clock.set(new Date("2026-12-15T16:50:00Z"));
    w.broker.setPrice("AAPL", 100); w.broker.setPrice("MSFT", 100);
    await executeHandler(await w.run("execute", "1650"), w.deps);
    const after = await w.db.select().from(s.trades).orderBy(s.trades.id);
    expect(after.map((t) => t.status)).toEqual(["cancelled", "submitted"]);
  });
});

describe("a later round re-checks earlier candidates whose link failed only for a temporary reason", () => {
  const URL1 = "https://www.sec.gov/Archives/edgar/data/1/x.htm";
  const cacheRow = (w: Awaited<ReturnType<typeof world>>, status: string, reason: string, excerpt: string) =>
    w.db.insert(s.fetch_cache).values({ url: canonicalUrl(URL1)!, method: "plain", status, reason, content_hash: "h", excerpt, fetched_at: w.clock.now() } as never);
  async function twoRounds(firstStatus: string, firstReason: string, firstExcerpt: string) {
    const w = await world();
    w.deps.llm = llm(w.db);
    const items = [item(1, "AAPL", "2026-12-15T11:00:00Z")];
    w.deps.news = { primaries: [{ id: "stub", tier: 1, fetchSince: async () => ({ status: "ok", items }) }], fallbacks: [] } as never;
    await cacheRow(w, firstStatus, firstReason, firstExcerpt);
    for (const slot of ["sync", "extract-1", "shortlist"]) await decideHandler(await w.run("decide", slot), w.deps);
    const [c1] = await w.db.select().from(s.cycles).where(eq(s.cycles.round, 1));
    expect(c1.status).toBe("quiet");
    w.clock.set(new Date("2026-12-15T16:30:00Z")); // the site now answers; no new news has arrived
    await cacheRow(w, "ok", "ok", "AAPL announces raised guidance");
    for (const slot of ["r2-sync", "r2-extract-1", "r2-shortlist", "r2-plan"]) await decideIntradayHandler(await w.run("decide-intraday", slot), w.deps);
    return w;
  }
  it("HTTP 403 in round 1: round 2 checks the same story again and plans the buy", async () => {
    const w = await twoRounds("blocked", "http_403", "");
    const [c2] = await w.db.select().from(s.cycles).where(eq(s.cycles.round, 2));
    expect(c2.status).toBe("ready");
    const t = await w.db.select().from(s.trades);
    expect(t.map((x) => [x.ticker, x.status])).toEqual([["AAPL", "planned"]]);
  });
  it("a page that did not name the company is not retried", async () => {
    const w = await twoRounds("ok", "ok", "MSFT announces raised guidance");
    const [c2] = await w.db.select().from(s.cycles).where(eq(s.cycles.round, 2));
    expect(c2.status).toBe("quiet");
    expect(await w.db.select().from(s.trades)).toHaveLength(0);
  });
});

describe("round slots and the dashboard", () => {
  it("triggers before the open or after the cutoff do not use up a round's stage slots", async () => {
    const w = await world({ INTRADAY_ROUNDS: 2 }, "2026-12-15T13:00:00Z");
    for (let i = 0; i < 8; i++) { expect((await claimJob("decide-intraday", undefined, w.deps)).claimed).toBe(false); w.clock.advance?.(60_000); }
    expect(await w.db.select().from(s.job_runs).where(eq(s.job_runs.job_name, "decide-intraday"))).toHaveLength(0);
    w.clock.set(new Date("2026-12-15T16:30:00Z"));
    const c = await claimJob("decide-intraday", undefined, w.deps);
    expect(c.claimed && c.run.slot).toBe("r2-sync");
  });
  it("two plan stages share a lease; other round stages do not", () => {
    expect(leaseGroupOf("decide-intraday", "r2-plan")).toBe("plan");
    expect(leaseGroupOf("decide-intraday", "r2-sync")).toBe("none");
  });
  it("the dashboard shows one line a day: a quiet evening plus a ready round is not a quiet day", async () => {
    const w = await world();
    await w.db.insert(s.cycles).values([{ trading_date: "2026-12-15", round: 1, status: "quiet", stage: "quiet", quiet_reason: "no_candidates" }, { trading_date: "2026-12-15", round: 2, status: "ready", stage: "ready", entries_approved: 1, candidates_count: 2 }]);
    expect(await getCycles(w.db as never)).toEqual([{ date: "2026-12-15", status: "ready", candidates: 2, approved: 1, quietReason: null }]);
  });
});
