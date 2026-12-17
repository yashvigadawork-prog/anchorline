// Revised window 17 to 23 Dec 2026 (Thu, Fri, then the weekend gap, Mon, Tue, Wed), 2-day hold, two in-session rounds a day.
// Simulated pilot window (spec Part 15): real job runner, fake clock, SimBroker, in-memory Postgres, scripted news and AI.
// Checks the hard rules over the whole week: every buy has a reason and a link, nothing above 10%, everything sold by 3 trading days,
// a report every morning, no failed job.
import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { reconcile } from "@/lib/broker/reconcile";
import { SimBroker } from "@/lib/broker/sim";
import { readBrakes, type Env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { seed } from "@/lib/db/seed";
import { ensureHoldDays } from "@/lib/rules/hold";
import { createFakeClock } from "@/lib/market/clock";
import { toTradingDay } from "@/lib/market/calendar";
import type { JobDeps } from "@/lib/jobs/context";
import { runJob } from "@/lib/jobs/runner";
import { DECIDE_STAGES, MONITOR_SLOTS, type JobName } from "@/lib/jobs/types";
import { SimMailer } from "@/lib/email/sim-mailer";
import { canonicalUrl } from "@/lib/news/text";
import type { LlmClient } from "@/lib/llm/types";
import { freshDb } from "../unit/_db-test-utils";

vi.setConfig({ testTimeout: 600_000, hookTimeout: 120_000 });
const DATES = ["2026-12-17", "2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23"];
const CAL = ["2026-12-16", ...DATES, "2026-12-24"].map((date) => toTradingDay({ date, open: "09:30", close: "16:00" }));
const BR = { AI_DAILY_BUDGET_USD: "4", AI_TOTAL_BUDGET_USD: "20", MAX_LLM_CALLS_PER_RUN: "300", MAX_ORDERS_PER_DAY: "100" };
// Three new stories a day. Price path after our buy at the open: up 7% (take profit), down 5% (stop), flat (time limit).
const STORIES: Record<string, { t: string; path: number[] }[]> = {
  "2026-12-17": [{ t: "ALFA", path: [100, 107] }, { t: "BRVO", path: [50, 47.5] }, { t: "CHRL", path: [80, 80.5] }],
  "2026-12-18": [{ t: "DLTA", path: [40, 40.2] }, { t: "ECHO", path: [60, 64.5] }],
  "2026-12-21": [{ t: "FOXT", path: [30, 28.5] }, { t: "GOLF", path: [70, 70] }],
  "2026-12-22": [{ t: "HTEL", path: [90, 90.3] }],
  "2026-12-23": [{ t: "INDG", path: [20, 20.1] }],
};
// Two extra stories a day, one that arrives before each in-session round.
const LATE: Record<string, { t: string; path: number[] }[][]> = {
  "2026-12-17": [[{ t: "JAYX", path: [25, 25] }], [{ t: "KILO", path: [35, 35] }]],
  "2026-12-18": [[{ t: "LIMA", path: [45, 45] }], [{ t: "MIKE", path: [55, 55] }]],
  "2026-12-21": [[{ t: "NOVA", path: [65, 65] }], [{ t: "OSCR", path: [75, 75] }]],
  "2026-12-22": [[{ t: "PAPA", path: [85, 85] }], [{ t: "QUBE", path: [95, 95] }]],
  "2026-12-23": [[{ t: "ROMO", path: [15, 15] }], [{ t: "SIER", path: [22, 22] }]],
};
const ALL = [...Object.values(STORIES).flat(), ...Object.values(LATE).flat(2)];
let seen = 0; // how many late stories are visible today
const at = (d: string, hhmm: string) => new Date(`${d}T${hhmm.slice(0, 2)}:${hhmm.slice(2)}:00Z`);

describe("simulated 17 to 23 Dec window, 2-day hold, with in-session rounds", () => {
  it("runs five trading days end to end and keeps the hard rules", async () => {
    const { db: raw } = await freshDb();
    const db = raw as unknown as Db;
    const clock = createFakeClock(at(DATES[0], "1200"));
    await seed(db, clock);
    await ensureHoldDays(db, clock.now()); // approved 18 Dec: hold at most 2 trading days
    const prices: Record<string, number> = { SPY: 500 };
    for (const x of ALL) prices[x.t] = x.path[0];
    const broker = new SimBroker({ clock, calendar: CAL, prices });
    const bars = (px: number) => Array.from({ length: 25 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, "0")}`, open: px, high: px, low: px, close: px, volume: 3_000_000 }));
    for (const [sym, px] of Object.entries(prices)) broker.setDailyBars(sym, bars(px));
    const env = { ALPACA_BASE_URL: "https://paper-api.alpaca.markets", TRADING_ENABLED: true, DRY_RUN: false, SIMULATION_MODE: true, PILOT_END_DATE: "2026-12-23", CLOSE_ALL_AT_PILOT_END: true, INTRADAY_ROUNDS: 2 } as Env;
    const mailer = new SimMailer();
    let today = DATES[0];
    let stepNow = 0;
    const llm: LlmClient = {
      async generateJson(req) {
        if (req.stage === "extract") {
          const tk = ALL.map((x) => x.t).find((t) => req.input.includes(t)) ?? "ALFA";
          return { ok: true, callId: "1", model: "m", costUsd: 0.001, data: { item_id: "1", is_tradeable_event: true, event_type: "guidance_change", primary_ticker: tk, company_name: tk, other_tickers: [], sector: "Industrials", direction: "bullish", materiality: 5, surprise: 5, is_confirmed: true, novelty: "new", likely_priced_in: "low", expected_horizon_days: 2, summary: `${tk} raised its full-year guidance`, key_facts: [`${tk} raised guidance`], main_risk: "market weakness", confidence: 0.9, not_tradeable_reason: null } as never };
        }
        const [call] = await db.insert(s.llm_calls).values({ stage: "decide", model: "m", status: "ok" }).returning();
        const cands = [...req.input.matchAll(/event_id="?(\d+)"?[^>]*?ticker="?([A-Z]+)/g)];
        return { ok: true, callId: String(call.id), model: "m", costUsd: 0.001, data: { entries: cands.map((m) => ({ event_id: m[1], ticker: m[2], conviction_tier: "B", thesis: `${m[2]} raised guidance, which is new and material`, why_not_priced_in: "Stock has not moved yet", expected_move_pct: [2, 5], exit_plan: "Sell at the deadline", main_risks: ["Market weakness"] })), exits: [], holds: [] } as never };
      },
    } as LlmClient;
    const news = { primaries: [{ id: "stub", tier: 1, fetchSince: async () => ({ status: "ok" as const, items: [...STORIES[today], ...LATE[today].slice(0, seen).flat()].map((x, i) => ({ sourceId: "stub", externalId: `${today}-${i}`, url: `https://www.sec.gov/Archives/${x.t}-${today}.htm`, title: `${x.t} raises guidance`, publisher: "SEC", publishedAt: new Date(clock.now().getTime() - 3600_000), excerpt: `${x.t} raised full-year guidance`, tickers: [x.t] })) }) }], fallbacks: [] };
    const deps = { db, broker, clock, env, brakes: readBrakes(BR), llm, mailer, news } as unknown as JobDeps;
    const startEquity = (await broker.getAccount()).equity;
    const runAt = async (d: string, hhmm: string, name: JobName) => {
      clock.set(at(d, hhmm));
      for (const x of ALL) broker.setPrice(x.t, x.path[Math.min(stepNow, x.path.length - 1)]); // keep prices under 2 minutes old
      const r = await runJob(name, undefined, deps);
      return r;
    };
    const setPx = (_d: string, _hhmm: string, step: number) => { stepNow = step; };

    for (const d of DATES) {
      today = d;
      stepNow = 0;
      clock.set(at(d, "1200"));
      seen = 0;
      for (const x of [...STORIES[d], ...LATE[d].flat()]) await db.insert(s.fetch_cache).values({ url: canonicalUrl(`https://www.sec.gov/Archives/${x.t}-${d}.htm`)!, method: "plain", status: "ok", reason: "ok", content_hash: `h-${x.t}`, excerpt: `${x.t} raised full-year guidance`, fetched_at: at(d, "1215") });
      for (const st of DECIDE_STAGES.map((_, i) => `12${String(30 + 2 * i).padStart(2, "0")}`)) await runAt(d, st.length === 4 ? st : st, "decide");
      await runAt(d, "1300", "email-intake");
      await runAt(d, "1330", "send-report");
      setPx(d, "1430", 0);
      await runAt(d, "1435", "execute");
      // Everything after the open runs in clock order: monitors every 15 min and the two in-session rounds.
      const steps: { hhmm: string; name: JobName }[] = MONITOR_SLOTS.map((m) => ({ hhmm: m, name: "monitor" as JobName }));
      for (const [h, m0] of [["16", 30], ["18", 0]] as const) for (let k = 0; k < DECIDE_STAGES.length; k++) steps.push({ hhmm: `${h}${String(m0 + 2 * k).padStart(2, "0")}`, name: "decide-intraday" });
      steps.sort((x, y) => Number(x.hhmm) - Number(y.hhmm) || (x.name === "monitor" ? -1 : 1));
      for (const st of steps) {
        if (st.name === "decide-intraday") seen = Number(st.hhmm) >= 1800 ? 2 : 1;
        const hh = Number(st.hhmm.slice(0, 2));
        setPx(d, st.hhmm, hh >= 17 ? 1 : 0);
        await runAt(d, st.hhmm, st.name);
      }
      setPx(d, "2030", 1);
      await runAt(d, "2030", "sweep");
      await runAt(d, "2052", "final-check");
      await runAt(d, "2115", "postclose");
    }

    const trades = await db.select().from(s.trades);
    const jobs = await db.select().from(s.job_runs);
    const cycles = await db.select().from(s.cycles);
    const emails = await db.select().from(s.emails);
    const summary = {
      trades: trades.length, byStatus: Object.fromEntries([...new Set(trades.map((t) => t.status))].map((k) => [k, trades.filter((t) => t.status === k).length])),
      exits: Object.fromEntries([...new Set(trades.map((t) => t.exit_reason_code))].map((k) => [String(k), trades.filter((t) => t.exit_reason_code === k).length])),
      cycles: cycles.map((c) => `${c.trading_date}:${c.stage}`), failedJobs: jobs.filter((j) => j.status === "failed").length, reportsQueued: emails.filter((e) => e.category === "report").length, mailSent: mailer.sent?.length,
    };
    console.log("FAILED", JSON.stringify(jobs.filter((j) => j.status === "failed").map((j) => [j.job_name, j.trading_date, j.slot, j.error, j.detail])));
    console.log("WEEK", JSON.stringify(summary));
    expect(jobs.filter((j) => j.status === "failed")).toEqual([]);
    expect(cycles.filter((c) => c.round === 1).map((c) => c.stage).every((x) => x === "ready" || x === "quiet")).toBe(true);
    expect(trades.length).toBeGreaterThanOrEqual(8);
    const late = cycles.filter((c) => c.round > 1);
    console.log("ROUNDS", JSON.stringify(late.map((c) => `${c.trading_date}:r${c.round}:${c.stage}`)));
    expect(late).toHaveLength(10); // 2 extra rounds on each of 5 days
    expect(late.every((c) => c.stage === "ready" || c.stage === "quiet")).toBe(true);
    const lateIds = new Set(late.map((c) => c.id));
    console.log("LATE TRADES", JSON.stringify(trades.filter((t) => t.cycle_id !== null && lateIds.has(t.cycle_id)).map((t) => [t.ticker, t.status])));
    expect(trades.some((t) => t.cycle_id !== null && lateIds.has(t.cycle_id) && t.entry_qty)).toBe(true); // an in-session plan really bought
    for (const t of trades) {
      expect(t.entry_reason).toBeTruthy(); // H6
      expect(JSON.stringify(t.risk_snapshot)).toContain("sec.gov");
      if (t.entry_qty) expect(t.entry_qty * (t.entry_price ?? 0)).toBeLessThanOrEqual(startEquity * 0.10 + 1); // H4
      expect(["closed", "cancelled", "skipped"].includes(t.status) || t.entry_qty === null).toBe(true);
    }
    expect((await broker.getPositions()).length).toBe(0); // H3: nothing left on 23 Dec
    expect(trades.filter((t) => t.entry_qty).every((t) => t.status === "closed")).toBe(true);
    for (const t of trades.filter((x) => x.entry_at)) { // 2-day hold: deadline is the entry day or the next trading day
      const e = DATES.indexOf(t.entry_at!.toISOString().slice(0, 10)), dl = DATES.indexOf(String(t.exit_deadline_date));
      expect(dl, `${t.ticker} deadline ${t.exit_deadline_date}`).toBeLessThanOrEqual(Math.min(e + 1, DATES.length - 1));
    }
    expect((mailer.sent ?? []).filter((m) => m.to === "report").length).toBeGreaterThanOrEqual(5); // H8: a report every morning
    const bodies = (mailer.sent ?? []).filter((m) => m.to === "report").map((m) => m.text);
    expect(bodies.slice(1).some((b) => /BOUGHT|SOLD/.test(b))).toBe(true); // QA F2: the report says what happened
    expect(bodies.slice(1).every((b) => !/Day change: n\/a/.test(b) || b === bodies[1])).toBe(true);
    expect((await reconcile({ broker, db, clock })).status).toBe("fresh");
    void canonicalUrl; void eq;
  });
});
