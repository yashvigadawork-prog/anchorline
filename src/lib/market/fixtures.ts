// Fixture calendar for tests and the simulation (spec Part 7.3). NOT a capture of Alpaca's calendar:
// it is built from the NYSE holiday page (https://www.nyse.com/markets/hours-calendars, read 12 Dec 2026,
// see docs/VERIFIED_FACTS.md). Real runs always use BrokerAdapter.getCalendar.
import { nyLocalToUtc } from "./calendar";
import type { IsoDate, TradingDay } from "./types";

/** Full-day NYSE holidays 2026 and 2027 (2027-12-24 is Christmas observed). */
export const NYSE_HOLIDAYS = [
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07",
  "2026-11-26", "2026-12-25",
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06",
  "2027-11-25", "2027-12-24",
] as const;

/** 1:00 pm New York close. */
export const NYSE_EARLY_CLOSES = ["2026-11-27", "2026-12-24", "2027-11-26"] as const;

/** Weekdays in [from, to] minus holidays, with 09:30 to 16:00 New York (13:00 on early closes). */
export function buildCalendar(from: IsoDate, to: IsoDate): TradingDay[] {
  const out: TradingDay[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    const date = new Date(t).toISOString().slice(0, 10);
    const dow = new Date(t).getUTCDay();
    if (dow === 0 || dow === 6 || (NYSE_HOLIDAYS as readonly string[]).includes(date)) continue;
    const close = (NYSE_EARLY_CLOSES as readonly string[]).includes(date) ? "13:00" : "16:00";
    out.push({ date, openUtc: nyLocalToUtc(date, "09:30"), closeUtc: nyLocalToUtc(date, close) });
  }
  return out;
}

/** 2 Nov 2026 to 31 Mar 2027: covers the pilot (14 to 18 Dec), both holidays, the early close and the March clock change. */
export const FIXTURE_CALENDAR: readonly TradingDay[] = buildCalendar("2026-11-02", "2027-03-31");
