// Order breaker (spec Part 7.5 item 2; docs/ARCHITECTURE.md 4.3, 13.2). Two limits, both counted in broker send attempts:
// the run plan (what this run may send) and MAX_ORDERS_PER_DAY (counted from orders.send_attempts, so a restart
// cannot reset it). When tripped, ONLY new buys stop; stops and exits for known trades continue (decisions A to C).
import { and, eq, gte, isNull, lt, sql } from "drizzle-orm";
import type { ReconcileDb } from "@/lib/broker/reconcile";
import { brake_events, orders, risk_events } from "@/lib/db/schema";
import type { Brakes, BrakeState } from "@/lib/config/env";
import type { Clock, IsoDate } from "@/lib/market/types";
import { nyLocalToUtc, tradingDateNY } from "@/lib/market/calendar";
import type { ActiveBrake, BrakeName } from "@/lib/risk/types";
import type { OrderIntent } from "./order-gate";

export interface RunAllowance {
  entryTradeIds: number[]; // today's saved plan; only in `execute` and its catch-up
  stopTradeIds: number[]; // open trades with filled qty and no live stop
  exitTradeIds: number[]; // open or closing trades
}
export type BreakerVerdict = { ok: true } | { ok: false; why: "outside_run_plan" | "daily_limit" | "tripped" | "brake_missing" };
export interface OrderBreaker {
  /** Entries: all four refusals. Stops and exits: only `outside_run_plan`. */
  check(intent: OrderIntent): Promise<BreakerVerdict>;
  /** Called before every broker send (retries too). Counts it and trips the breaker at the daily limit. */
  recordSend(clientOrderId: string, attempt: number): Promise<void>;
}

export async function loadActiveBrakes(db: ReconcileDb, now?: Date): Promise<ActiveBrake[]> {
  const rows = (await db.select().from(brake_events).where(isNull(brake_events.reset_at)))
    // A daily-loss halt covers its own trading day only (policy 4); with `now` given, an older one no longer blocks buys (QA F5).
    .filter((r) => !(now && r.brake === "halt" && (r.detail as { kind?: string } | null)?.kind === "daily_loss" && tradingDateNY(r.at) < tradingDateNY(now)));
  return rows.map((r) => ({ id: r.id, brake: r.brake as BrakeName, at: r.at, detail: r.detail }));
}

/** One transaction: brake row plus a high-severity risk_events row. The admin alert is sent by the caller (email, Step 9). */
export async function tripBrake(
  db: ReconcileDb, b: { brake: BrakeName; detail: Record<string, string | number | boolean>; ticker?: string; at: Date },
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.insert(brake_events).values({ brake: b.brake, detail: b.detail, at: b.at });
    await tx.insert(risk_events).values({
      rule_id: `brake_${b.brake}`, ticker: b.ticker ?? null, detail: JSON.stringify(b.detail), severity: "high", at: b.at,
    });
  });
}

/** Send attempts of orders created on this New York trading date. */
export async function ordersSentOn(db: ReconcileDb, tradingDate: IsoDate): Promise<number> {
  const start = nyLocalToUtc(tradingDate, "00:00");
  const d = new Date(`${tradingDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  const next = d.toISOString().slice(0, 10);
  const [row] = await db.select({ n: sql<number>`coalesce(sum(${orders.send_attempts}), 0)::int` }).from(orders)
    .where(and(gte(orders.created_at, start), lt(orders.created_at, nyLocalToUtc(next, "00:00"))));
  return Number(row?.n ?? 0);
}

export async function createOrderBreaker(deps: {
  db: ReconcileDb; clock: Clock; brakes: BrakeState; runId: string; tradingDate: IsoDate; allowance: RunAllowance;
}): Promise<OrderBreaker> {
  const { db, clock, brakes, runId, tradingDate, allowance } = deps;
  const isTripped = async () => (await loadActiveBrakes(db)).some((b) => b.brake === "order_breaker");
  const trip = async (reason: string, extra: Record<string, string | number | boolean> = {}) => {
    if (!(await isTripped())) await tripBrake(db, { brake: "order_breaker", detail: { reason, runId, tradingDate, ...extra }, at: clock.now() });
  };
  const planFor = (i: OrderIntent) => (i.purpose === "entry" ? allowance.entryTradeIds : i.purpose === "stop" ? allowance.stopTradeIds : allowance.exitTradeIds);
  const limit = (b: Brakes) => b.maxOrdersPerDay;

  return {
    async check(intent) {
      if (!planFor(intent).includes(intent.tradeId)) {
        await trip("outside_run_plan", { purpose: intent.purpose, tradeId: intent.tradeId });
        return { ok: false, why: "outside_run_plan" };
      }
      if (intent.purpose !== "entry") return { ok: true };
      if (!brakes.ok) return { ok: false, why: "brake_missing" };
      if (await isTripped()) return { ok: false, why: "tripped" };
      const sent = await ordersSentOn(db, tradingDate);
      if (sent >= limit(brakes.brakes)) {
        await trip("daily_limit", { sent, limit: limit(brakes.brakes) });
        return { ok: false, why: "daily_limit" };
      }
      return { ok: true };
    },
    async recordSend(clientOrderId) {
      await db.update(orders).set({ send_attempts: sql`${orders.send_attempts} + 1`, updated_at: clock.now() })
        .where(eq(orders.client_order_id, clientOrderId));
      if (brakes.ok && (await ordersSentOn(db, tradingDate)) >= limit(brakes.brakes)) await trip("daily_limit", { limit: limit(brakes.brakes) });
    },
  };
}
