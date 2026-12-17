// Pure calculations on rows already read from the database. No I/O, no clock unless passed in.
import { FIXTURE_CALENDAR } from "@/lib/market/fixtures";
import { isOpenAt, isTradingDay, nextTradingDay, tradingDateNY } from "@/lib/market/calendar";
import { isoDay, istKey } from "./format";
import type { Brake, Cycle, Skipped, Snap, TradeRow } from "./queries";
import { isCompleted, PILOT_TRADES, START_EQUITY } from "./queries";

export type Level = "running" | "paused" | "waiting" | "stale";
export type Status = { level: Level; label: string; lastAt: Date | null; marketNote: string | null };

const MIN = 60_000;

export function marketOpen(now: Date): boolean {
  try { return isOpenAt(FIXTURE_CALENDAR, now); } catch { return false; }
}

/** UX_SPEC section 5: stale after 20 min in market hours, after 26 h otherwise. */
export function isStale(lastAt: Date | null, now: Date): boolean {
  if (!lastAt) return false;
  const age = now.getTime() - lastAt.getTime();
  return marketOpen(now) ? age > 20 * MIN : age > 26 * 60 * MIN;
}

export function activeBrakes(brakes: Brake[]): Brake[] {
  return brakes.filter((b) => b.resetAt === null);
}

export function computeStatus(snaps: Snap[], brakes: Brake[], now: Date): Status {
  const lastAt = snaps.at(-1)?.at ?? null;
  const open = marketOpen(now);
  const marketNote = open ? null : `US market closed.${lastAt ? ` Showing the last US trading day, ${lastAt.toLocaleDateString("en-GB", { timeZone: "America/New_York", day: "numeric", month: "short", year: "numeric" })}.` : ""}`;
  if (activeBrakes(brakes).length > 0) return { level: "paused", label: "Paused for safety", lastAt, marketNote };
  if (isStale(lastAt, now)) return { level: "stale", label: "Data may be out of date", lastAt, marketNote };
  if (!open || !lastAt) return { level: "waiting", label: "Waiting for market open", lastAt, marketNote };
  return { level: "running", label: "Running normally", lastAt, marketNote };
}

export type Headline = {
  started: boolean; equity: number; startEquity: number; returnPct: number | null; returnUsd: number;
  spyPct: number | null; vsSpy: number | null; largestPct: number | null; largestTicker: string | null;
};

export function headline(snaps: Snap[]): Headline {
  const first = snaps[0], last = snaps.at(-1);
  if (!first || !last) {
    return { started: false, equity: START_EQUITY, startEquity: START_EQUITY, returnPct: null, returnUsd: 0, spyPct: null, vsSpy: null, largestPct: null, largestTicker: null };
  }
  const returnPct = (last.equity / first.equity - 1) * 100;
  const spyPct = first.spy && last.spy ? (last.spy / first.spy - 1) * 100 : null;
  let big: { symbol: string; value: number } | null = null;
  for (const p of last.positions) if (!big || p.value > big.value) big = p;
  return {
    started: true, equity: last.equity, startEquity: first.equity, returnPct, returnUsd: last.equity - first.equity, spyPct,
    vsSpy: spyPct == null ? null : returnPct - spyPct,
    largestPct: big && last.equity > 0 ? (big.value / last.equity) * 100 : null, largestTicker: big?.symbol ?? null,
  };
}

export type ChartPoint = { at: Date; equity: number; spy: number | null };
/** SPY rebased to the first snapshot: spy / first spy * first equity. */
export function chartPoints(snaps: Snap[]): ChartPoint[] {
  const first = snaps[0];
  return snaps.map((sn) => ({ at: sn.at, equity: sn.equity, spy: first?.spy && sn.spy ? (sn.spy / first.spy) * first.equity : null }));
}

export function returnAfterCosts(h: Headline, totalCost: number): number | null {
  return h.started ? ((h.equity - totalCost) / h.startEquity - 1) * 100 : null;
}

export type TradeStats = { done: number; wins: number; winRate: number | null; best: TradeRow | null; worst: TradeRow | null };
export function tradeStats(trades: TradeRow[]): TradeStats {
  const done = trades.filter((t) => isCompleted(t) && t.pnlUsd != null);
  const sorted = [...done].sort((a, b) => b.pnlUsd! - a.pnlUsd!);
  const wins = done.filter((t) => t.pnlUsd! > 0).length;
  return { done: trades.filter(isCompleted).length, wins, winRate: done.length ? (wins / done.length) * 100 : null, best: sorted[0] ?? null, worst: sorted.at(-1) ?? null };
}

/** Today's change: latest equity minus the last snapshot of the previous US trading day. */
export function todayChange(snaps: Snap[]): { usd: number; pct: number } | null {
  const last = snaps.at(-1);
  if (!last) return null;
  const d = tradingDateNY(last.at);
  const prev = [...snaps].reverse().find((sn) => tradingDateNY(sn.at) < d);
  return prev ? { usd: last.equity - prev.equity, pct: (last.equity / prev.equity - 1) * 100 } : null;
}

/** The newest cycle, when it made no trade. */
export function quietDay(cycles: Cycle[]): Cycle | null {
  const c = cycles[0];
  return c && c.approved === 0 && c.quietReason !== null ? c : null;
}

export const quietText = (c: Cycle) =>
  `Quiet day, ${isoDay(c.date)}: no trade was made. Reason: ${c.quietReason}. Staying in cash is a valid result.`;

/** Plain sentences built by code from the numbers (not AI). */
export function sentences(h: Headline, ts: Pick<TradeStats, "done" | "wins">, startDay: string | null, limit = 10): string[] {
  if (!h.started) return ["The pilot has not started yet. The first numbers appear after the first trading day."];
  const out: string[] = [];
  const since = startDay ? ` since ${startDay}` : "";
  const r = h.returnPct ?? 0;
  const verb = r >= 0 ? "up" : "down";
  let line = `The pilot is ${verb} ${Math.abs(Math.round(r * 10) / 10).toFixed(1)}%${since}`;
  if (h.vsSpy != null) {
    const v = Math.abs(Math.round(h.vsSpy * 10) / 10).toFixed(1);
    line += `, ${v} points ${h.vsSpy >= 0 ? "ahead of" : "behind"} the S&P 500 (SPY)`;
  }
  out.push(`${line}.`);
  out.push(`${ts.done} of ${PILOT_TRADES} planned trades are finished${ts.done ? `; ${ts.wins} made money` : ""}.`);
  if (h.largestPct != null) out.push(`No stock is more than ${h.largestPct.toFixed(1)}% of the portfolio; the limit is ${limit}%.`);
  else out.push(`No stock is held right now; the limit for any one stock is ${limit}% of the portfolio.`);
  return out;
}

export type DayResult = { date: string; change: number | null; pct: number | null; trades: number };
/** One row per IST day: change against the previous day's last snapshot, and how many positions were bought. */
export function dayResults(snaps: Snap[], trades: Pick<TradeRow, "entryAt">[]): DayResult[] {
  const last = new Map<string, number>();
  for (const sn of snaps) last.set(istKey(sn.at), sn.equity);
  const bought = new Map<string, number>();
  for (const t of trades) if (t.entryAt) bought.set(istKey(t.entryAt), (bought.get(istKey(t.entryAt)) ?? 0) + 1);
  let prev: number | undefined = snaps[0]?.equity;
  const seen = [...last.keys()].sort();
  return [...new Set([...seen, ...bought.keys()])].sort().map((date) => {
    const equity = last.get(date);
    const before = prev;
    if (equity != null) prev = equity;
    const has = equity != null && before != null && date !== seen[0];
    return { date, change: has ? equity - before : null, pct: has ? (equity / before - 1) * 100 : null, trades: bought.get(date) ?? 0 };
  });
}

/** How far below its highest point so far the portfolio is, in percent (0 or negative). */
export function drawdown(snaps: Snap[]): { at: Date; pct: number }[] {
  let peak = 0;
  return snaps.map((sn) => { peak = Math.max(peak, sn.equity); return { at: sn.at, pct: peak > 0 ? (sn.equity / peak - 1) * 100 : 0 }; });
}

/** Counts rows by a label, biggest first. */
export function countBy<T>(rows: T[], key: (r: T) => string): { label: string; value: number }[] {
  const m = new Map<string, number>();
  for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + 1);
  return [...m].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
}

/** The next scheduled `decide` job: 12:30 UTC on a US trading day (decision D12). */
export function nextDecisionRun(now: Date): Date {
  const at = (d: string) => new Date(`${d}T12:30:00Z`);
  const date = tradingDateNY(now);
  return at(isTradingDay(FIXTURE_CALENDAR, date) && now < at(date) ? date : nextTradingDay(FIXTURE_CALENDAR, date));
}

/** What happened on the current US trading day (New York date, so one evening session is never split). */
export function todaySummary(trades: TradeRow[], skipped: Skipped[], cycles: Cycle[], now: Date) {
  const date = tradingDateNY(now);
  const on = (at: Date | null) => at != null && tradingDateNY(at) === date;
  return {
    date,
    bought: trades.filter((t) => on(t.entryAt)),
    sold: trades.filter((t) => on(t.exitAt)),
    skipped: skipped.filter((x) => on(x.at)),
    cycle: cycles.find((c) => c.date === date) ?? null,
  };
}
