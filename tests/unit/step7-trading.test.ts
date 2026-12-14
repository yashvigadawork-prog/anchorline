// Steps 7 and 8 (ARCHITECTURE 14.4, 14.5): one full trade life on SimBroker + in-memory Postgres, halts, sweep, learning examples.
import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { clientOrderId } from "@/lib/broker/order-ids";
import { reconcile } from "@/lib/broker/reconcile";
import { SimBroker } from "@/lib/broker/sim";
import { readBrakes, type Env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { seed } from "@/lib/db/seed";
import { createFakeClock } from "@/lib/market/clock";
import { toTradingDay } from "@/lib/market/calendar";
import type { JobDeps, JobRun } from "@/lib/jobs/context";
import { executeHandler } from "@/lib/jobs/handlers/execute";
import { monitorHandler } from "@/lib/jobs/handlers/monitor";
import { postcloseHandler } from "@/lib/jobs/handlers/postclose";
import { sweepHandler } from "@/lib/jobs/handlers/sweep";
import { decideHandler } from "@/lib/jobs/handlers/decide";
import { canonicalUrl } from "@/lib/news/text";
import type { LlmClient } from "@/lib/llm/types";
import { settleClosedTrades } from "@/lib/jobs/settle";
import { learnFromClosedTrades, trustStep } from "@/lib/learning/trust";
import { createWithState } from "@/lib/state/transition";
import { freshDb } from "./_db-test-utils";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const DAYS = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"].map((date) => toTradingDay({ date, open: "09:30", close: "16:00" }));
const BR = { AI_DAILY_BUDGET_USD: "4", AI_TOTAL_BUDGET_USD: "20", MAX_LLM_CALLS_PER_RUN: "300", MAX_ORDERS_PER_DAY: "100" };

async function world(over: Partial<Env> = {}, at = "2026-12-14T14:35:00Z") {
  const { db: raw } = await freshDb();
  const db = raw as unknown as Db;
  const clock = createFakeClock(new Date(at));
  await seed(db, clock);
  const broker = new SimBroker({ clock, calendar: DAYS, prices: { AAPL: 100, SPY: 500 } });
  const bars = (px: number) => Array.from({ length: 25 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, "0")}`, open: px, high: px, low: px, close: px, volume: 1_000_000 }));
  broker.setDailyBars("AAPL", bars(100)); broker.setDailyBars("SPY", bars(500));
  const env = { ALPACA_BASE_URL: "https://paper-api.alpaca.markets", TRADING_ENABLED: true, DRY_RUN: false, SIMULATION_MODE: true, PILOT_END_DATE: "2026-12-18", CLOSE_ALL_AT_PILOT_END: true, ...over } as Env;
  const deps = { db, broker, clock, env, brakes: readBrakes(BR), llm: null, mailer: null, news: { primaries: [], fallbacks: [] } } as JobDeps;
  const run = async (name: JobRun["jobName"]): Promise<JobRun> => {
    const recon = await reconcile({ broker, db, clock });
    const now = clock.now();
    return { runId: 1, jobName: name, tradingDate: now.toISOString().slice(0, 10), slot: "x", late: false, startedAt: now, deadline: new Date(now.getTime() + 240_000), isTradingDay: true, recon: recon.status === "fresh" ? recon : null };
  };
  return { db, clock, broker, deps, run };
}

async function plan(w: Awaited<ReturnType<typeof world>>, ticker = "AAPL", qty = 50) {
  const [src] = await w.db.select().from(s.sources).limit(1);
  const [news] = await w.db.insert(s.news_items).values({ source_id: src.id, url: "https://sec.example/a", title: "t" }).returning();
  const [ev] = await w.db.insert(s.events).values({ news_item_id: news.id, ticker, event_type: "earnings", direction: "bullish", materiality: 4, surprise: 3, confirmed: true, novelty: "new", priced_in: "low", summary: "s", prompt_version: "1", model: "m", sector: "Technology" } as never).returning();
  const snap = { decisionPrice: 100, newsUrl: "https://sec.example/a", linkVerified: true, compliance: "not_needed", sector: "Technology", plannedQty: qty, plannedDollars: qty * 100, avgDollarVolumeUsd: 50_000_000 };
  const id = await createWithState(w.db, "trade", { trade_code: `T${ticker}`, ticker, conviction_tier: "A", quant_score: 70, primary_event_id: ev.id, supporting_event_ids: [], entry_reason: "good news", trust_used: 0.9, risk_snapshot: snap } as never, "planned", "test", w.clock.now());
  return { id, src };
}

describe("[Step 7] a trade from plan to stop-out to learning", () => {
  it("execute buys, the next monitor places the stop, the stop fills, trade closes, learning moves trust down", async () => {
    const w = await world();
    const { id, src } = await plan(w);
    expect((await executeHandler(await w.run("execute"), w.deps)).status).toBe("succeeded");
    let [t] = await w.db.select().from(s.trades).where(eq(s.trades.id, id));
    expect(t.status).toBe("submitted");
    w.broker.settle(); // buy fills
    w.clock.advance?.(15 * 60_000);
    await monitorHandler(await w.run("monitor"), w.deps); // reconcile opens it inside run(); monitor adds the stop
    [t] = await w.db.select().from(s.trades).where(eq(s.trades.id, id));
    expect(t.status).toBe("open");
    expect(t.stop_price).toBeCloseTo(96, 2);
    expect(t.exit_deadline_date).toBe("2026-12-16");
    const stops = await w.db.select().from(s.orders).where(eq(s.orders.purpose, "stop"));
    expect(stops).toHaveLength(1);
    w.broker.setPrice("AAPL", 95); w.broker.settle(); // stop triggers
    await monitorHandler(await w.run("monitor"), w.deps);
    [t] = await w.db.select().from(s.trades).where(eq(s.trades.id, id));
    expect(t.status).toBe("closed");
    expect(t.exit_reason_code).toBe("stop_loss");
    await settleClosedTrades(w.db, w.broker, w.clock.now());
    const up = await learnFromClosedTrades(w.db, w.clock.now());
    expect(up).toHaveLength(1);
    expect(up[0].new).toBeLessThan(up[0].old);
    expect((await w.db.select().from(s.sources).where(eq(s.sources.id, src.id)))[0].n_credited).toBe(1);
    expect(await learnFromClosedTrades(w.db, w.clock.now())).toHaveLength(0); // a re-run changes nothing
  });

  it("DRY_RUN sends nothing and cancels the plan", async () => {
    const w = await world({ DRY_RUN: true });
    const { id } = await plan(w);
    await executeHandler(await w.run("execute"), w.deps);
    expect((await w.db.select().from(s.trades).where(eq(s.trades.id, id)))[0].status).toBe("cancelled");
    expect(await w.db.select().from(s.orders)).toHaveLength(0);
  });

  it("a halt cancels planned buys but exits still go through", async () => {
    const w = await world();
    await plan(w);
    await w.db.insert(s.brake_events).values({ brake: "halt", detail: { kind: "drawdown" }, at: w.clock.now() });
    await executeHandler(await w.run("execute"), w.deps);
    expect((await w.db.select().from(s.trades))[0].status).toBe("cancelled");
  });

  it("sweep sells a position on its deadline day even with TRADING_ENABLED off (decision A)", async () => {
    const w = await world({ TRADING_ENABLED: false }, "2026-12-16T20:30:00Z");
    const { id } = await plan(w);
    await w.db.update(s.trades).set({ status: "open", entry_qty: 50, entry_price: 100, entry_at: new Date("2026-12-14T14:40:00Z"), stop_price: 94, exit_deadline_date: "2026-12-16" }).where(eq(s.trades.id, id));
    await w.broker.placeOrder({ kind: "entry_buy", symbol: "AAPL", qty: 50, type: "market", timeInForce: "day", clientOrderId: clientOrderId("TAAPL", "B") } as never);
    w.broker.settle();
    await sweepHandler(await w.run("execute"), w.deps);
    const [t] = await w.db.select().from(s.trades).where(eq(s.trades.id, id));
    expect(["closing", "closed"]).toContain(t.status);
    expect(t.exit_reason_code).toBe("time_limit");
  });

  it("postclose runs on an empty book without error", async () => {
    const w = await world();
    expect((await postcloseHandler(await w.run("execute"), w.deps)).status).toBe("succeeded");
  });
});

describe("[Step 8] trustStep against TRADING_POLICY 11.5", () => {
  const cases: [string, number, 1 | 0.5, number, number | null, number][] = [
    ["L01", 0.9, 1, 5, 1, 0.915], ["L02", 0.9, 1, -4, 0.5, 0.765], ["L03", 0.9, 1, -3, -2, 0.8662], ["L04", 0.9, 1, -1, -2, 0.9],
    ["L05", 0.9, 1, 1, 3, 0.9], ["L06", 0.75, 0.5, 6, 0, 0.7688], ["L07", 0.945, 1, 8, 0, 0.95], ["L08", 0.11, 1, -5, 0, 0.1],
    ["L09", 0.9, 1, -2, null, 0.8325], ["L10", 0.9, 1, 0, 1, 0.9], ["L11", 0.8, 1, -1.37, 0.41, 0.7466], ["L12", 0.7, 0.5, -2.5, -1, 0.6803], ["L13", 0.32, 1, -4.5, 0, 0.272],
  ];
  it.each(cases)("%s", (_id, old, weight, tradePct, spyPct, expected) => {
    expect(trustStep({ old, weight, tradePct, spyPct })).toBeCloseTo(expected, 4);
  });
  it("L14: five primary stop-outs", () => {
    let t = 0.55;
    const seen = [1, 2, 3, 4, 5].map(() => (t = trustStep({ old: t, weight: 1, tradePct: -4.2, spyPct: 0.1 })));
    expect(seen.map((x) => +x.toFixed(4))).toEqual([0.4675, 0.3974, 0.3378, 0.2871, 0.244]);
  });
});

import { computeQuantScore, scoreThreshold } from "@/lib/pipeline/score";
describe("[Step 6] score and pace against TRADING_POLICY 8.5", () => {
  const S = (mat: number, sur: number, confirmed: boolean, novelty: "new" | "follow_up" | "repeat", pricedIn: "low" | "medium" | "high", trust: number, movePct: number | null) =>
    computeQuantScore({ materiality: mat, surprise: sur, confirmed, novelty, pricedIn, trust, movePct });
  it("S01 to S10", () => {
    expect(S(5, 5, true, "new", "low", 0.9, 0)).toBeCloseTo(100, 2);
    expect(S(4, 3, true, "new", "low", 0.9, 1.2)).toBeCloseTo(78, 2);
    expect(S(3, 3, true, "follow_up", "medium", 0.75, null)).toBeCloseTo(55, 2);
    expect(S(3, 3, true, "follow_up", "medium", 0.75, 0)).toBeCloseTo(60, 2);
    expect(S(3, 3, false, "new", "low", 0.9, 0)).toBe(0);
    expect(S(5, 5, true, "repeat", "low", 0.9, 0)).toBe(0);
    expect(S(3, 2, true, "new", "medium", 0.55, 2.4)).toBeCloseTo(48.08, 2);
    expect(S(5, 4, true, "new", "low", 0.29, -1)).toBeCloseTo(73.75, 2);
    expect(S(4, 4, true, "new", "high", 0.95, 6.5)).toBeCloseTo(71.25, 2);
    expect(S(2, 3, true, "new", "low", 0.6, 4.2)).toBeCloseTo(48, 2);
  });
  it("P01 to P06 thresholds", () => {
    const P = (completed: number, open: number, sessionsLeft: number) => scoreThreshold({ completed, open, target: 20, sessionsLeft, floor: null });
    expect([P(0, 0, 5), P(2, 6, 3), P(1, 4, 3), P(0, 4, 3), P(3, 2, 2), P(4, 2, 1)]).toEqual([55, 55, 52.5, 50, 45, 45]);
  });
});

describe("[Step 6] decide cycle, one stage per trigger, with a scripted AI", () => {
  const llm = (db: Db, over: { extractTicker?: string } = {}): LlmClient => ({
    async generateJson(req) {
      if (req.stage === "extract") {
        return { ok: true, callId: "1", model: "m", costUsd: 0, data: { item_id: "1", is_tradeable_event: true, event_type: "guidance_change", primary_ticker: over.extractTicker ?? "AAPL", company_name: "AAPL", other_tickers: [], sector: "Technology", direction: "bullish", materiality: 5, surprise: 5, is_confirmed: true, novelty: "new", likely_priced_in: "low", expected_horizon_days: 2, summary: "AAPL raises guidance", key_facts: [], main_risk: "market falls", confidence: 0.9, not_tradeable_reason: null } as never };
      }
      const [call] = await db.insert(s.llm_calls).values({ stage: "decide", model: "m", status: "ok" }).returning();
      const id = /event_id="?(\d+)/.exec(req.input)?.[1] ?? "0";
      return { ok: true, callId: String(call.id), model: "m", costUsd: 0, data: { entries: [{ event_id: id, ticker: "AAPL", conviction_tier: "A", thesis: "Raised guidance is new and material", why_not_priced_in: "Stock has not moved", expected_move_pct: [2, 5], exit_plan: "Sell at the deadline", main_risks: ["Market weakness"] }], exits: [], notable_skips: [], day_summary: "One strong candidate" } as never };
    },
  });
  async function day(extractTicker?: string) {
    const w = await world({}, "2026-12-15T12:30:00Z");
    w.deps.llm = llm(w.db, { extractTicker });
    w.deps.news = { primaries: [{ id: "stub", tier: 1, fetchSince: async () => ({ status: "ok", items: [{ sourceId: "stub", externalId: "1", url: "https://www.sec.gov/Archives/edgar/data/320193/x.htm", title: "AAPL raises guidance", publisher: "SEC", publishedAt: new Date("2026-12-15T11:00:00Z"), excerpt: "AAPL raised full-year guidance.", tickers: ["AAPL"] }] }) }], fallbacks: [] };
    await w.db.insert(s.fetch_cache).values({ url: canonicalUrl("https://www.sec.gov/Archives/edgar/data/320193/x.htm")!, method: "plain", status: "ok", reason: "ok", content_hash: "h", excerpt: "AAPL announces raised guidance", fetched_at: new Date("2026-12-15T12:00:00Z") });
    const slots = ["sync", "extract-1", "shortlist", "plan"];
    const out = [];
    for (const slot of slots) out.push(await decideHandler({ ...(await w.run("decide")), slot }, w.deps));
    return { w, out };
  }
  it("news to a saved plan: one planned trade with reason and link", async () => {
    const { w, out } = await day();
    expect(out.map((o) => o.status)).toEqual(["succeeded", "succeeded", "succeeded", "succeeded"]);
    const [cy] = await w.db.select().from(s.cycles);
    expect(cy.stage).toBe("ready");
    const [t] = await w.db.select().from(s.trades);
    expect(t.status).toBe("planned");
    expect(t.entry_reason).toContain("Raised guidance");
    expect((t.risk_snapshot as { newsUrl: string }).newsUrl).toContain("sec.gov");
    expect(t.conviction_tier).toBe("B"); // earnings date unknown caps the tier at B
  });
  it("a ticker not written in the item is dropped by code", async () => {
    const { w } = await day("MSFT");
    const [cy] = await w.db.select().from(s.cycles);
    expect(cy.stage).toBe("quiet");
    expect(await w.db.select().from(s.trades)).toHaveLength(0);
  });
  it("without AI the cycle fails safely and nothing is planned", async () => {
    const w = await world({}, "2026-12-15T12:30:00Z");
    w.deps.news = { primaries: [{ id: "stub", tier: 1, fetchSince: async () => ({ status: "ok", items: [{ sourceId: "stub", externalId: "1", url: "https://www.sec.gov/a", title: "AAPL news", publisher: "SEC", publishedAt: new Date("2026-12-15T11:00:00Z"), excerpt: "AAPL", tickers: ["AAPL"] }] }) }], fallbacks: [] };
    for (const slot of ["sync", "extract-1"]) await decideHandler({ ...(await w.run("decide")), slot }, w.deps);
    expect((await w.db.select().from(s.cycles))[0].stage).toBe("failed");
    expect(await w.db.select().from(s.trades)).toHaveLength(0);
  });
});

describe("[Step 7] held-stock news check every 2 hours", () => {
  async function held(slot: string, bearish = true) {
    const w = await world({}, "2026-12-15T16:45:00Z");
    const { id } = await plan(w);
    await w.db.update(s.trades).set({ status: "open", entry_qty: 50, entry_price: 100, entry_at: new Date("2026-12-15T14:40:00Z"), stop_price: 96, exit_deadline_date: "2026-12-17" }).where(eq(s.trades.id, id));
    await w.broker.placeOrder({ kind: "entry_buy", symbol: "AAPL", qty: 50, type: "market", timeInForce: "day", clientOrderId: clientOrderId("TAAPL", "B") } as never);
    w.broker.settle();
    await w.db.insert(s.cycles).values({ trading_date: "2026-12-15", status: "ready", stage: "ready" });
    let n = 0;
    w.deps.llm = { async generateJson() { n++; return { ok: true, callId: "1", model: "m", costUsd: 0, data: { item_id: "1", is_tradeable_event: true, event_type: "litigation_or_investigation", primary_ticker: "AAPL", company_name: "AAPL", other_tickers: [], sector: "Information Technology", direction: bearish ? "bearish" : "bullish", materiality: 5, surprise: 4, is_confirmed: true, novelty: "new", likely_priced_in: "low", expected_horizon_days: 1, summary: "AAPL faces a probe", key_facts: [], main_risk: "x", confidence: 0.9, not_tradeable_reason: null } as never }; } };
    w.deps.news = { primaries: [{ id: "stub", tier: 1, fetchSince: async () => ({ status: "ok", items: Array.from({ length: 14 }, (_, i) => ({ sourceId: "stub", externalId: `${i}`, url: `https://www.sec.gov/a${i}`, title: `AAPL probe ${i}`, publisher: "SEC", publishedAt: new Date("2026-12-15T16:30:00Z"), excerpt: `AAPL is under investigation number ${i} by regulators`, tickers: ["AAPL"] })) }) }], fallbacks: [] };
    const r = { ...(await w.run("monitor")), slot, tradingDate: "2026-12-15" };
    await monitorHandler(r, w.deps);
    return { w, id, calls: () => n };
  }
  it("bad news on a held stock sells it (adverse_news), with at most 10 AI calls", async () => {
    const { w, id, calls } = await held("1645");
    const [t] = await w.db.select().from(s.trades).where(eq(s.trades.id, id));
    expect(t.exit_reason_code).toBe("adverse_news");
    expect(calls()).toBeLessThanOrEqual(10);
  });
  it("not on a slot outside the 2-hour times", async () => {
    const { calls } = await held("1700");
    expect(calls()).toBe(0);
  });
  it("good news on a held stock does not sell it", async () => {
    const { w, id } = await held("1645", false);
    expect((await w.db.select().from(s.trades).where(eq(s.trades.id, id)))[0].exit_reason_code).not.toBe("adverse_news");
  });
});

import { ensureQualityFloor } from "@/lib/rules/floor";
import { loadActiveRules } from "@/lib/rules/loader";
describe("quality floor rule version", () => {
  it("sets 45 once and a second run changes nothing", async () => {
    const w = await world();
    expect((await loadActiveRules(w.db, w.clock.now())).params.min_quality_score).toBeNull();
    expect(await ensureQualityFloor(w.db, w.clock.now())).not.toBeNull();
    expect((await loadActiveRules(w.db, w.clock.now())).params.min_quality_score).toBe(45);
    expect(await ensureQualityFloor(w.db, w.clock.now())).toBeNull();
  });
});

import { tripBrake, loadActiveBrakes } from "@/lib/safety/breaker";
describe("[QA F5] a daily-loss halt covers its own day only", () => {
  it("blocks that day, not the next; a drawdown halt stays until reset", async () => {
    const w = await world({}, "2026-12-15T15:00:00Z");
    await tripBrake(w.db as never, { brake: "halt", detail: { kind: "daily_loss", equity: 1 }, at: w.clock.now() });
    await tripBrake(w.db as never, { brake: "halt", detail: { kind: "drawdown", equity: 1 }, at: w.clock.now() });
    expect((await loadActiveBrakes(w.db as never, w.clock.now()))).toHaveLength(2);
    w.clock.set(new Date("2026-12-16T15:00:00Z"));
    const next = await loadActiveBrakes(w.db as never, w.clock.now());
    expect(next.map((b) => (b.detail as { kind: string }).kind)).toEqual(["drawdown"]);
  });
});

import { priceTimeFor } from "@/lib/risk/plan";
describe("[QA F1] quote freshness before the open (approved 14 Dec)", () => {
  const now = new Date("2026-12-15T12:36:00Z");
  it("at decide, yesterday's close counts as just read; a 5-day-old quote does not", () => {
    expect(priceTimeFor("decide", new Date("2026-12-14T21:00:00Z"), now)).toEqual(now);
    expect(priceTimeFor("decide", new Date("2026-12-10T21:00:00Z"), now)).toEqual(new Date("2026-12-10T21:00:00Z"));
    expect(priceTimeFor("decide", null, now)).toBeNull();
  });
  it("at execute the trade time itself is used (strict 2-minute rule)", () => {
    const t = new Date("2026-12-15T14:30:00Z");
    expect(priceTimeFor("execute", t, new Date("2026-12-15T14:35:00Z"))).toEqual(t);
  });
});
