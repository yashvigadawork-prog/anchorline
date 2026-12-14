// Written by backend, to be reviewed. Covers T-CLK-* and T-DLN-* of tests/cases/step1-2.md.
import { describe, expect, it } from "vitest";
import {
  exitDeadlineDate, getTradingDay, isOpenAt, isPastDeadline, isTradingDay, nextOpenAfter, nextTradingDay, nyLocalToUtc,
  sweepTime, tradingDateNY, tradingDaysBetween,
} from "@/lib/market/calendar";
import { createFakeClock } from "@/lib/market/clock";
import { buildCalendar, FIXTURE_CALENDAR as CAL } from "@/lib/market/fixtures";
import { marketState } from "@/lib/market/state";
import type { TradingDay } from "@/lib/market/types";
import { ConfigError, TimeoutError } from "@/lib/safety/errors";

const PILOT_END = "2026-12-18";
const deadline = (entry: string, hold = 3, flag = false, cal: readonly TradingDay[] = CAL) =>
  exitDeadlineDate(cal, entry, hold, PILOT_END, flag);
const iso = (d: Date) => d.toISOString();

describe("time zone conversion (T-CLK-08, T-CLK-07)", () => {
  it("converts New York local times with the right offset on both sides of a clock change", () => {
    expect(iso(nyLocalToUtc("2026-10-30", "09:30"))).toBe("2026-10-30T13:30:00.000Z"); // summer time
    expect(iso(nyLocalToUtc("2026-11-02", "09:30"))).toBe("2026-11-02T14:30:00.000Z"); // winter time
    expect(iso(nyLocalToUtc("2027-03-12", "09:30"))).toBe("2027-03-12T14:30:00.000Z");
    expect(iso(nyLocalToUtc("2027-03-15", "09:30"))).toBe("2027-03-15T13:30:00.000Z");
    expect(iso(nyLocalToUtc("2026-12-14", "16:00"))).toBe("2026-12-14T21:00:00.000Z");
  });
  it("trading date is the New York date, not UTC or IST", () => {
    expect(tradingDateNY(new Date("2026-12-15T02:00:00Z"))).toBe("2026-12-14");
    expect(tradingDateNY(new Date("2026-12-15T04:59:00Z"))).toBe("2026-12-14");
    expect(tradingDateNY(new Date("2026-12-15T05:00:00Z"))).toBe("2026-12-15");
  });
});

describe("market hours come from the calendar, never from constants (T-CLK-01, T-CLK-02)", () => {
  it("follows an unusual fixture open and close", () => {
    const odd: TradingDay[] = [{ date: "2026-12-14", openUtc: new Date("2026-12-14T15:00:00Z"), closeUtc: new Date("2026-12-14T19:00:00Z") }];
    expect(isOpenAt(odd, new Date("2026-12-14T14:45:00Z"))).toBe(false);
    expect(isOpenAt(odd, new Date("2026-12-14T16:00:00Z"))).toBe(true);
    expect(isOpenAt(odd, new Date("2026-12-14T19:00:00Z"))).toBe(false);
  });
  it("boundaries of a normal December day", () => {
    const at = (t: string) => isOpenAt(CAL, new Date(`2026-12-14T${t}Z`));
    expect([at("14:29:59.999"), at("14:30:00.000"), at("20:59:59.999"), at("21:00:00.000")]).toEqual([false, true, true, false]);
  });
  it("early close on 24 Dec 2026 ends at 18:00Z and the sweep is 30 minutes earlier", () => {
    expect(iso(getTradingDay(CAL, "2026-12-24").closeUtc)).toBe("2026-12-24T18:00:00.000Z");
    expect(iso(sweepTime(CAL, "2026-12-24"))).toBe("2026-12-24T17:30:00.000Z");
    expect(iso(sweepTime(CAL, "2026-12-16"))).toBe("2026-12-16T20:30:00.000Z");
    expect(isOpenAt(CAL, new Date("2026-12-24T18:00:00Z"))).toBe(false);
  });
});

describe("trading days (T-CLK-03, T-CLK-04, T-CLK-06)", () => {
  it("weekend, holidays and the day after", () => {
    expect(isTradingDay(CAL, "2026-12-12")).toBe(false); // Saturday
    expect(isTradingDay(CAL, "2026-12-13")).toBe(false);
    expect(isTradingDay(CAL, "2026-12-14")).toBe(true);
    expect(isTradingDay(CAL, "2026-12-25")).toBe(false);
    expect(isTradingDay(CAL, "2026-11-26")).toBe(false); // Thanksgiving
    expect(isTradingDay(CAL, "2027-01-01")).toBe(false);
    expect(nextTradingDay(CAL, "2026-12-12")).toBe("2026-12-14");
    expect(nextTradingDay(CAL, "2026-12-24")).toBe("2026-12-28");
    expect(nextTradingDay(CAL, "2026-12-31")).toBe("2027-01-04");
    expect(iso(nextOpenAfter(CAL, new Date("2026-12-12T12:30:00Z"))!)).toBe("2026-12-14T14:30:00.000Z");
  });
  it("a weekday outside the calendar is an error, not a guess", () => {
    expect(() => isTradingDay(CAL, "2028-06-01")).toThrow(ConfigError);
    expect(() => isTradingDay([], "2026-12-14")).toThrow(ConfigError);
    expect(() => nextTradingDay(CAL, "2027-03-31")).toThrow(ConfigError);
  });
  it("counts trading days with both ends included", () => {
    expect(tradingDaysBetween(CAL, "2026-12-14", "2026-12-18")).toBe(5);
    expect(tradingDaysBetween(CAL, "2026-12-14", "2026-12-14")).toBe(1);
    expect(tradingDaysBetween(CAL, "2026-12-18", "2026-12-14")).toBe(0);
    expect(tradingDaysBetween(CAL, "2026-12-23", "2026-12-28")).toBe(3); // 23, 24, 28
  });
});

describe("exit deadline (D1; T-DLN-01 to T-DLN-14)", () => {
  it.each([
    ["2026-12-14", "2026-12-16"], ["2026-12-15", "2026-12-17"], ["2026-12-16", "2026-12-18"],
  ])("entry %s, hold 3 -> %s (entry day is day 1)", (entry, want) => expect(deadline(entry)).toBe(want));
  it("Thursday 17 Dec entry crosses the weekend: capped to the 18th, else Monday 21st", () => {
    expect(deadline("2026-12-17", 3, true)).toBe("2026-12-18");
    expect(deadline("2026-12-17", 3, false)).toBe("2026-12-21");
  });
  it("final pilot day 18 Dec: same-day exit when capped, else Tuesday 22nd", () => {
    expect(deadline("2026-12-18", 3, true)).toBe("2026-12-18");
    expect(deadline("2026-12-18", 3, false)).toBe("2026-12-22");
  });
  it("weekend skipped", () => {
    expect(deadline("2026-12-10")).toBe("2026-12-14");
    expect(deadline("2026-12-11")).toBe("2026-12-15");
  });
  it("holidays and year end; entries after the pilot end are not capped (D9)", () => {
    expect(deadline("2026-12-23", 3, true)).toBe("2026-12-28");
    expect(deadline("2026-12-24", 3, true)).toBe("2026-12-29");
    expect(deadline("2026-12-30", 3, true)).toBe("2027-01-04");
  });
  it("clock change in March is not 24-hour arithmetic", () => {
    expect(deadline("2027-03-12", 3, false)).toBe("2027-03-16");
  });
  it("hold limits 1, 2, 3, 5", () => {
    expect([1, 2, 3, 5].map((h) => deadline("2026-12-14", h))).toEqual(["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-18"]);
  });
  it("a pilot end that is not a trading day caps to the trading day before it", () => {
    expect(exitDeadlineDate(CAL, "2026-12-23", 3, "2026-12-25", true)).toBe("2026-12-24");
  });
  it.each([0, -1, 2.5, NaN])("bad hold %s is a typed error", (h) => expect(() => deadline("2026-12-14", h)).toThrow(ConfigError));
  it("entry on a non-trading day or past the calendar is a typed error", () => {
    for (const d of ["2026-12-12", "2026-12-25"]) {
      expect(() => deadline(d)).toThrow(expect.objectContaining({ code: "NOT_A_TRADING_DAY" }));
    }
    expect(() => deadline("2027-03-30", 3)).toThrow(expect.objectContaining({ code: "CALENDAR_RANGE" }));
  });
  it("does not depend on the machine time zone", () => {
    const original = process.env.TZ;
    try {
      for (const tz of ["Asia/Kolkata", "UTC", "America/New_York"]) {
        process.env.TZ = tz;
        expect(deadline("2026-12-17", 3, true)).toBe("2026-12-18");
        expect(tradingDateNY(new Date("2026-12-15T04:59:00Z"))).toBe("2026-12-14");
        expect(iso(nyLocalToUtc("2026-12-14", "09:30"))).toBe("2026-12-14T14:30:00.000Z");
      }
    } finally {
      process.env.TZ = original;
    }
  });
  it("past-deadline boundary at the close", () => {
    expect(isPastDeadline(CAL, "2026-12-16", new Date("2026-12-16T20:59:59Z"))).toBe(false);
    expect(isPastDeadline(CAL, "2026-12-16", new Date("2026-12-16T21:00:00Z"))).toBe(true);
    expect(isPastDeadline(CAL, "2026-12-16", new Date("2026-12-17T14:35:00Z"))).toBe(true);
  });
  it("early-close deadline day uses its real close", () => {
    expect(isPastDeadline(CAL, "2026-12-24", new Date("2026-12-24T18:00:00Z"))).toBe(true);
  });
});

describe("generated fixture calendar", () => {
  it("has exactly the five pilot days and drops the holidays", () => {
    expect(CAL.filter((d) => d.date >= "2026-12-14" && d.date <= "2026-12-18")).toHaveLength(5);
    expect(buildCalendar("2026-12-21", "2027-01-04").map((d) => d.date)).toEqual(
      ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-04"]);
  });
});

describe("clocks and market state (T-CLK-05, T-CLK-10)", () => {
  it("a fake clock moves only when told; sleep advances it at once", async () => {
    const c = createFakeClock(new Date("2026-12-14T12:00:00Z"));
    expect(c.now().getTime()).toBe(c.now().getTime());
    await c.sleep(4_000);
    expect(iso(c.now())).toBe("2026-12-14T12:00:04.000Z");
    c.set(new Date("2026-12-15T00:00:00Z"));
    c.advance(1);
    expect(iso(c.now())).toBe("2026-12-15T00:00:00.001Z");
  });
  it("a failed clock read is unknown, never open", async () => {
    const failing = { getClock: async () => { throw new TimeoutError("alpaca", "x"); } };
    expect(await marketState(failing)).toBe("unknown");
    const open = { getClock: async () => ({ timestamp: new Date(0), isOpen: true, nextOpen: new Date(0), nextClose: new Date(0) }) };
    expect(await marketState(open)).toBe("open");
  });
});
