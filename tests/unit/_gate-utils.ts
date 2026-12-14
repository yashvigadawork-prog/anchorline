// Shared setup for the order-gate tests: in-memory Postgres (real migrations) + SimBroker + fake clock.
import { vi } from "vitest";
import { reconcile } from "@/lib/broker/reconcile";
import { SimBroker } from "@/lib/broker/sim";
import { readBrakes } from "@/lib/config/env";
import * as s from "@/lib/db/schema";
import { createFakeClock } from "@/lib/market/clock";
import type { RiskPass } from "@/lib/risk/types";
import { createOrderBreaker, type RunAllowance } from "@/lib/safety/breaker";
import type { GateContext } from "@/lib/safety/order-gate";
import { freshDb } from "./_db-test-utils";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
export const T0 = "2026-12-14T15:00:00Z"; // Monday, market open
export const BRAKE_ENV = { AI_DAILY_BUDGET_USD: "5", AI_TOTAL_BUDGET_USD: "20", MAX_LLM_CALLS_PER_RUN: "50", MAX_ORDERS_PER_DAY: "100" };
export const GOOD_ENV = { ALPACA_BASE_URL: "https://paper-api.alpaca.markets", TRADING_ENABLED: true, DRY_RUN: false, SIMULATION_MODE: true };

export async function setup(o: { prices?: Record<string, number>; brakeEnv?: Record<string, string | undefined> } = {}) {
  const { db, client } = await freshDb();
  const clock = createFakeClock(new Date(T0));
  const sim = new SimBroker({ clock, prices: o.prices ?? { AAPL: 50, MSFT: 100 } });
  const brakes = readBrakes({ ...BRAKE_ENV, ...o.brakeEnv });
  const mkCtx = async (allow: Partial<RunAllowance> & { tradeIds?: number[] }, over: Partial<GateContext> = {}): Promise<GateContext> => {
    const ids = allow.tradeIds ?? [];
    const recon = await reconcile({ broker: sim, db, clock });
    const breaker = await createOrderBreaker({
      db, clock, brakes, runId: "r1", tradingDate: "2026-12-14",
      allowance: { entryTradeIds: ids, stopTradeIds: ids, exitTradeIds: ids, ...allow },
    });
    return {
      broker: sim, db, clock, env: { ...GOOD_ENV }, brakes, activeBrakes: [], breaker,
      recon: recon.status === "fresh" ? recon : null, runId: "r1", jobName: "execute", ...over,
    };
  };
  return { db, client, clock, sim, brakes, mkCtx };
}
export type Setup = Awaited<ReturnType<typeof setup>>;

let n = 0;
export async function seedTrade(db: Setup["db"], code: string, ticker: string, status: string, extra: Record<string, unknown> = {}) {
  n++;
  const [src] = await db.insert(s.sources).values({ name: `s${n}`, domain: `${code}.example`, tier: 1, base_trust: 0.5, current_trust: 0.5 }).returning();
  const [news] = await db.insert(s.news_items).values({ source_id: src.id, url: `https://${code}.example/a`, title: "t" }).returning();
  const [ev] = await db.insert(s.events).values({ news_item_id: news.id, ticker, event_type: "earnings", direction: "bullish", materiality: 4, surprise: 3, confirmed: true, novelty: "new", priced_in: "low", summary: "s", prompt_version: "v1", model: "m" }).returning();
  const [t] = await db.insert(s.trades).values({ trade_code: code, ticker, status, primary_event_id: ev.id, entry_reason: "because", ...extra } as never).returning();
  return t;
}

/** Test-only RiskPass (the real one only comes from the risk engine). */
export const riskPass = (qty: number, price: number, at: Date): RiskPass =>
  ({ pass: true, qty, dollars: qty * price, dataFreshAt: at, checkedAt: at, results: [] }) as unknown as RiskPass;
