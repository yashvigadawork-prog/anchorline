// Trading-calendar functions (spec Part 7.2, 8.4, decision D1). Pure: they only read the calendar list
// that came from BrokerAdapter.getCalendar. No market hour or holiday is written here (Part 7.2).
import { ConfigError } from "@/lib/safety/errors";
import type { IsoDate, TradingDay } from "./types";

const NY = "America/New_York";

// ---------- New York time <-> UTC ----------

const nyParts = new Intl.DateTimeFormat("en-US", {
  timeZone: NY, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

function nyFields(at: Date): { y: number; m: number; d: number; h: number; mi: number; s: number } {
  const p = Object.fromEntries(nyParts.formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return { y: p.year, m: p.month, d: p.day, h: p.hour, mi: p.minute, s: p.second };
}

/** The calendar date in New York for an instant. Keys job idempotency and the 3-day count (T-CLK-07). */
export function tradingDateNY(at: Date): IsoDate {
  const { y, m, d } = nyFields(at);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function nyOffsetMs(at: Date): number {
  const f = nyFields(at);
  return Date.UTC(f.y, f.m - 1, f.d, f.h, f.mi, f.s) - Math.floor(at.getTime() / 1000) * 1000;
}

/** "2026-12-24" + "13:00" in New York local time -> the UTC instant. Handles the clock changes. */
export function nyLocalToUtc(date: IsoDate, hhmm: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const [h, mi] = hhmm.split(":").map(Number);
  const naive = Date.UTC(y, m - 1, d, h, mi);
  const first = naive - nyOffsetMs(new Date(naive));
  return new Date(naive - nyOffsetMs(new Date(first)));
}

/** One item of Alpaca's calendar reply (HH:MM New York local) -> a TradingDay in UTC. */
export function toTradingDay(item: { date: IsoDate; open: string; close: string }): TradingDay {
  return { date: item.date, openUtc: nyLocalToUtc(item.date, item.open), closeUtc: nyLocalToUtc(item.date, item.close) };
}

// ---------- calendar lookups ----------

const isWeekend = (date: IsoDate): boolean => {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  return dow === 0 || dow === 6;
};

function assertCovered(calendar: readonly TradingDay[], date: IsoDate): void {
  if (calendar.length === 0) throw new ConfigError("config", "Trading calendar is empty.", { code: "CALENDAR_RANGE" });
  if (date < calendar[0].date || date > calendar[calendar.length - 1].date) {
    throw new ConfigError("config", `Trading calendar does not cover ${date}. Fetch a wider range.`, { code: "CALENDAR_RANGE" });
  }
}

const find = (calendar: readonly TradingDay[], date: IsoDate) => calendar.find((d) => d.date === date);

/** Weekends are never trading days. A weekday outside the calendar range is an error, never a guess (T-CLK-06). */
export function isTradingDay(calendar: readonly TradingDay[], date: IsoDate): boolean {
  if (isWeekend(date)) return false;
  assertCovered(calendar, date);
  return find(calendar, date) !== undefined;
}

export function getTradingDay(calendar: readonly TradingDay[], date: IsoDate): TradingDay {
  if (!isTradingDay(calendar, date)) {
    throw new ConfigError("config", `${date} is not a trading day.`, { code: "NOT_A_TRADING_DAY" });
  }
  return find(calendar, date)!;
}

export function nextTradingDay(calendar: readonly TradingDay[], date: IsoDate): IsoDate {
  if (!isWeekend(date)) assertCovered(calendar, date);
  const next = calendar.find((d) => d.date > date);
  if (!next) {
    throw new ConfigError("config", `Trading calendar has no trading day after ${date}.`, { code: "CALENDAR_RANGE" });
  }
  return next.date;
}

/** Trading days in [from, to], both ends included. `to` before `from` = 0. */
export function tradingDaysBetween(calendar: readonly TradingDay[], from: IsoDate, to: IsoDate): number {
  if (to < from) return 0;
  if (!isWeekend(from)) assertCovered(calendar, from);
  if (!isWeekend(to)) assertCovered(calendar, to);
  return calendar.filter((d) => d.date >= from && d.date <= to).length;
}

/**
 * D1: entry day is day 1, so Monday entry with maxHoldDays 3 exits by Wednesday close.
 * Part 8.4: with closeAllAtPilotEnd and an entry on or before pilotEndDate, never later than pilotEndDate
 * (if that is not a trading day, the last trading day before it).
 */
export function exitDeadlineDate(
  calendar: readonly TradingDay[], entryDate: IsoDate, maxHoldDays: number,
  pilotEndDate: IsoDate | undefined, closeAllAtPilotEnd: boolean,
): IsoDate {
  if (!Number.isInteger(maxHoldDays) || maxHoldDays < 1) {
    throw new ConfigError("config", "maxHoldDays must be a whole number of 1 or more.", { code: "BAD_HOLD_DAYS" });
  }
  getTradingDay(calendar, entryDate); // NOT_A_TRADING_DAY or CALENDAR_RANGE
  const start = calendar.findIndex((d) => d.date === entryDate);
  const hit = calendar[start + maxHoldDays - 1];
  if (!hit) {
    throw new ConfigError("config", "Trading calendar ends before the exit deadline. Fetch a wider range.", { code: "CALENDAR_RANGE" });
  }
  if (closeAllAtPilotEnd && pilotEndDate !== undefined && entryDate <= pilotEndDate && hit.date > pilotEndDate) {
    const capped = [...calendar].reverse().find((d) => d.date <= pilotEndDate);
    return capped!.date; // exists: the entry day itself qualifies
  }
  return hit.date;
}

/** Time to start selling deadline positions: 30 minutes before that day's real close (Part 7.2; early closes honoured). */
export function sweepTime(calendar: readonly TradingDay[], date: IsoDate): Date {
  return new Date(getTradingDay(calendar, date).closeUtc.getTime() - 30 * 60_000);
}

/** True while the market is open at `at`: open <= at < close of that day's session. */
export function isOpenAt(calendar: readonly TradingDay[], at: Date): boolean {
  const day = find(calendar, tradingDateNY(at));
  return day !== undefined && at >= day.openUtc && at < day.closeUtc;
}

/** The deadline is overdue once that day's close has passed (T-DLN-15). Later days are past too. */
export function isPastDeadline(calendar: readonly TradingDay[], deadline: IsoDate, at: Date): boolean {
  return at >= getTradingDay(calendar, deadline).closeUtc;
}

/** The next session open strictly after `at`, or null if the calendar has none. */
export function nextOpenAfter(calendar: readonly TradingDay[], at: Date): Date | null {
  return calendar.find((d) => d.openUtc > at)?.openUtc ?? null;
}
