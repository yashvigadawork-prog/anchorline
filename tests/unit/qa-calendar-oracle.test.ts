// QA (independent). T-CLK-*, T-DLN-*: calendar, clock and the 3-trading-day deadline (D1, H3, K4).
// The expected values here do NOT come from the code under test. The calendar below is written out by hand
// from the NYSE holiday list (VERIFIED_FACTS row 36) with the UTC offsets worked out by hand:
//   US clocks change on Sun 1 Nov 2026 (back) and Sun 14 Mar 2027 (forward), so Nov 2 2026 to Mar 12 2027 is UTC-5
//   (open 14:30Z, close 21:00Z) and from Mon 15 Mar 2027 it is UTC-4 (open 13:30Z, close 20:00Z). Early close 13:00 NY
//   is 18:00Z in winter.
// NOT a capture of Alpaca's calendar (no keys): see the NOT RUN list in docs/QA_REPORT.md.
import { spawnSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import {
  exitDeadlineDate, getTradingDay, isOpenAt, isPastDeadline, isTradingDay, nextOpenAfter, nextTradingDay, nyLocalToUtc,
  sweepTime, toTradingDay, tradingDateNY, tradingDaysBetween,
} from "@/lib/market/calendar";
import { FIXTURE_CALENDAR } from "@/lib/market/fixtures";
import type { TradingDay } from "@/lib/market/types";

const HOLIDAYS = new Set(["2026-11-26", "2026-12-25", "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26"]);
const EARLY = new Set(["2026-11-27", "2026-12-24"]);

function oracleCalendar(): TradingDay[] {
  const out: TradingDay[] = [];
  for (let t = Date.UTC(2026, 10, 2); t <= Date.UTC(2027, 2, 31); t += 86_400_000) {
    const d = new Date(t);
    const date = d.toISOString().slice(0, 10);
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6 || HOLIDAYS.has(date)) continue;
    const summer = date >= "2027-03-15";
    const open = summer ? "13:30" : "14:30";
    const close = EARLY.has(date) ? "18:00" : summer ? "20:00" : "21:00";
    out.push({ date, openUtc: new Date(`${date}T${open}:00Z`), closeUtc: new Date(`${date}T${close}:00Z`) });
  }
  return out;
}
const ORACLE = oracleCalendar();
const ORACLE_DATES = ORACLE.map((d) => d.date);

/** Brute-force deadline from the hand-made day list. */
function expectedDeadline(entry: string, hold: number, pilotEnd: string | undefined, flag: boolean): string {
  const i = ORACLE_DATES.indexOf(entry);
  let r = ORACLE_DATES[i + hold - 1];
  if (flag && pilotEnd !== undefined && entry <= pilotEnd && r > pilotEnd) r = [...ORACLE_DATES].filter((d) => d <= pilotEnd).pop()!;
  return r;
}
const iso = (d: Date) => d.toISOString();

describe("oracle calendar sanity (control)", () => {
  it("the pilot week has exactly five trading days and the known holidays are absent", () => {
    expect(ORACLE_DATES.filter((d) => d >= "2026-12-14" && d <= "2026-12-18")).toHaveLength(5);
    for (const h of HOLIDAYS) expect(ORACLE_DATES).not.toContain(h);
    expect(ORACLE_DATES).toContain("2026-12-24");
  });
});

describe("[T-CLK-08] the fixture calendar equals the hand-made one (dates, opens and closes, across both clock changes)", () => {
  it("same days", () => expect(FIXTURE_CALENDAR.map((d) => d.date)).toEqual(ORACLE_DATES));
  it("same open and close instants for every day", () => {
    const bad = FIXTURE_CALENDAR.filter((d, i) => iso(d.openUtc) !== iso(ORACLE[i].openUtc) || iso(d.closeUtc) !== iso(ORACLE[i].closeUtc)).map((d) => d.date);
    expect(bad).toEqual([]);
  });
  it("Alpaca-style items (NY local HH:MM) convert to the right UTC on both sides of each clock change", () => {
    const t = (date: string, hhmm: string) => iso(toTradingDay({ date, open: hhmm, close: hhmm }).openUtc);
    expect(t("2026-10-30", "09:30")).toBe("2026-10-30T13:30:00.000Z"); // still summer time
    expect(t("2026-11-02", "09:30")).toBe("2026-11-02T14:30:00.000Z");
    expect(t("2027-03-12", "09:30")).toBe("2027-03-12T14:30:00.000Z");
    expect(t("2027-03-15", "09:30")).toBe("2027-03-15T13:30:00.000Z");
    expect(iso(toTradingDay({ date: "2026-12-24", open: "09:30", close: "13:00" }).closeUtc)).toBe("2026-12-24T18:00:00.000Z");
    expect(iso(nyLocalToUtc("2027-03-15", "16:00"))).toBe("2027-03-15T20:00:00.000Z");
  });
});

describe("[T-DLN-01 to T-DLN-12] exit deadline: every entry day, every hold 1 to 5, both flag values, against the brute-force oracle", () => {
  const entries = ORACLE_DATES.slice(0, ORACLE_DATES.length - 8);
  for (const flag of [false, true]) {
    for (const hold of [1, 2, 3, 4, 5]) {
      it(`hold ${hold}, CLOSE_ALL_AT_PILOT_END=${flag}, ${entries.length} entry days`, () => {
        const bad: string[] = [];
        for (const e of entries) {
          const got = exitDeadlineDate(FIXTURE_CALENDAR, e, hold, "2026-12-18", flag);
          const want = expectedDeadline(e, hold, "2026-12-18", flag);
          if (got !== want) bad.push(`${e}: got ${got}, want ${want}`);
        }
        expect(bad).toEqual([]);
      });
    }
  }
  it("without a pilot end date the flag changes nothing", () => {
    expect(exitDeadlineDate(FIXTURE_CALENDAR, "2026-12-17", 3, undefined, true)).toBe("2026-12-21");
  });
});

describe("[T-DLN-01 to T-DLN-10] the cases named in the case file, with literal answers", () => {
  const d = (entry: string, hold = 3, flag = true) => exitDeadlineDate(FIXTURE_CALENDAR, entry, hold, "2026-12-18", flag);
  it.each([
    ["Mon 14 Dec buy exits Wed 16 Dec close, not Thu 17", "2026-12-14", true, "2026-12-16"],
    ["Tue 15 Dec", "2026-12-15", true, "2026-12-17"],
    ["Wed 16 Dec", "2026-12-16", true, "2026-12-18"],
    ["Thu 17 Dec, flag on: capped to Fri 18", "2026-12-17", true, "2026-12-18"],
    ["Thu 17 Dec, flag off: across the weekend to Mon 21", "2026-12-17", false, "2026-12-21"],
    ["Fri 18 Dec, flag on: same day", "2026-12-18", true, "2026-12-18"],
    ["Fri 18 Dec, flag off: Tue 22", "2026-12-18", false, "2026-12-22"],
    ["Thu 10 Dec across the weekend: Mon 14", "2026-12-10", true, "2026-12-14"],
    ["Fri 11 Dec: Tue 15", "2026-12-11", true, "2026-12-15"],
    ["Wed 23 Dec across Christmas and a weekend: Mon 28", "2026-12-23", true, "2026-12-28"],
    ["Thu 24 Dec (early close): Tue 29", "2026-12-24", true, "2026-12-29"],
    ["Wed 30 Dec across New Year's Day: Mon 4 Jan", "2026-12-30", true, "2027-01-04"],
    ["Fri 12 Mar 2027 across the March clock change: Tue 16", "2027-03-12", true, "2027-03-16"],
    ["Mon 23 Nov 2026 across Thanksgiving (Thu 26): Wed 25", "2026-11-23", true, "2026-11-25"],
    ["Tue 24 Nov 2026: Fri 27 (early close day)", "2026-11-24", true, "2026-11-27"],
    ["Wed 25 Nov 2026 (day 1), Fri 27 (day 2, Thanksgiving skipped), Mon 30 (day 3)", "2026-11-25", true, "2026-11-30"],
  ])("%s", (_n, entry, flag, want) => expect(d(entry as string, 3, flag as boolean)).toBe(want));

  it("a hold of 1, 2, 3, 5 from Mon 14 Dec gives Mon, Tue, Wed, Fri", () => {
    expect([1, 2, 3, 5].map((h) => exitDeadlineDate(FIXTURE_CALENDAR, "2026-12-14", h, "2026-12-18", false))).toEqual(["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-18"]);
  });
  it("a Saturday, Sunday or holiday entry is a typed error, never moved", () => {
    for (const e of ["2026-12-12", "2026-12-13", "2026-12-25", "2027-01-01", "2026-11-26"]) {
      expect(() => d(e), e).toThrow(expect.objectContaining({ code: "NOT_A_TRADING_DAY" }));
    }
  });
  it.each([0, -1, 2.5, NaN, Infinity, -Infinity, undefined as unknown as number, null as unknown as number, "3" as unknown as number])(
    "hold %s is a typed error", (h) => expect(() => exitDeadlineDate(FIXTURE_CALENDAR, "2026-12-14", h, "2026-12-18", true)).toThrow(expect.objectContaining({ code: "BAD_HOLD_DAYS" })));
  it("a calendar that ends before the deadline is a CALENDAR_RANGE error (no weekday guessing)", () => {
    const short = FIXTURE_CALENDAR.filter((x) => x.date <= "2026-12-15");
    expect(() => exitDeadlineDate(short, "2026-12-14", 3, undefined, false)).toThrow(expect.objectContaining({ code: "CALENDAR_RANGE" }));
    expect(() => exitDeadlineDate([], "2026-12-14", 3, undefined, false)).toThrow(expect.objectContaining({ code: "CALENDAR_RANGE" }));
    expect(() => exitDeadlineDate(FIXTURE_CALENDAR, "2030-01-02", 3, undefined, false)).toThrow(expect.objectContaining({ code: "CALENDAR_RANGE" }));
  });
  it("a calendar day removed from the data is treated as closed (the data decides, not the weekday)", () => {
    const noTue = FIXTURE_CALENDAR.filter((x) => x.date !== "2026-12-15");
    expect(exitDeadlineDate(noTue, "2026-12-14", 3, undefined, false)).toBe("2026-12-17");
    expect(isTradingDay(noTue, "2026-12-15")).toBe(false);
  });
  it("an impossible date string is never reported as a trading day", () => {
    for (const bad of ["2026-13-45", "garbage", "", "2026-12-32"]) {
      let v: boolean | "threw" = "threw";
      try { v = isTradingDay(FIXTURE_CALENDAR, bad); } catch { /* throwing is also safe */ }
      expect(v, bad).not.toBe(true);
    }
  });
});

describe("[T-DLN-14] the same answers in every time zone and with the machine date set to 2030", () => {
  const probe = (tz: string) =>
    spawnSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", "tests/unit/_tz-probe.ts"], { cwd: process.cwd(), encoding: "utf8", env: { PATH: process.env.PATH ?? "", TZ: tz } as unknown as NodeJS.ProcessEnv, timeout: 60_000 });
  it("Asia/Kolkata, UTC and America/New_York child processes print identical JSON", () => {
    const outs = ["Asia/Kolkata", "UTC", "America/New_York", "Pacific/Auckland"].map((tz) => {
      const r = probe(tz);
      expect(r.status, r.stderr).toBe(0);
      return r.stdout.trim();
    });
    expect(new Set(outs).size).toBe(1);
    const parsed = JSON.parse(outs[0]);
    expect(parsed.deadlines[0]).toEqual(["2026-12-16", "2026-12-16"]); // Mon 14 Dec entry
    expect(parsed.dates).toEqual(["2026-12-14", "2026-12-14", "2026-12-15", "2027-03-14", "2027-03-15"]);
    expect(parsed.open).toEqual([false, true, true, false, true, false]);
    expect(parsed.sweep).toEqual(["2026-12-16T20:30:00.000Z", "2026-12-24T17:30:00.000Z", "2027-03-16T19:30:00.000Z"]);
    expect(parsed.next).toBe("2026-12-14T14:30:00.000Z");
  }, 120_000);
  it("with the system date mocked to 2030 the deadline functions give the same answers", () => {
    vi.useFakeTimers({ now: new Date("2030-06-01T00:00:00Z") });
    try {
      expect(exitDeadlineDate(FIXTURE_CALENDAR, "2026-12-14", 3, "2026-12-18", true)).toBe("2026-12-16");
      expect(tradingDateNY(new Date("2026-12-15T04:59:00Z"))).toBe("2026-12-14");
    } finally { vi.useRealTimers(); }
  });
});

describe("[T-CLK-02, T-CLK-07, T-CLK-08] market open boundaries and trading date, from the hand-made calendar", () => {
  const open = (t: string) => isOpenAt(ORACLE, new Date(t));
  it("normal winter day: closed, open, open, closed at the millisecond edges", () => {
    expect([open("2026-12-14T14:29:59.999Z"), open("2026-12-14T14:30:00.000Z"), open("2026-12-14T20:59:59.999Z"), open("2026-12-14T21:00:00.000Z")]).toEqual([false, true, true, false]);
  });
  it("early close 24 Dec 2026 closes at 18:00Z, not 21:00Z", () => {
    expect([open("2026-12-24T17:59:59.999Z"), open("2026-12-24T18:00:00.000Z"), open("2026-12-24T20:00:00.000Z")]).toEqual([true, false, false]);
  });
  it("summer-time day 15 Mar 2027 opens at 13:30Z and closes at 20:00Z", () => {
    expect([open("2027-03-15T13:29:59.999Z"), open("2027-03-15T13:30:00.000Z"), open("2027-03-15T19:59:59.999Z"), open("2027-03-15T20:00:00.000Z")]).toEqual([false, true, true, false]);
  });
  it("closed on Sat 12 Dec, Sun 13 Dec, Fri 25 Dec, Thu 26 Nov, Fri 1 Jan", () => {
    for (const t of ["2026-12-12T15:00:00Z", "2026-12-13T15:00:00Z", "2026-12-25T15:00:00Z", "2026-11-26T15:00:00Z", "2027-01-01T15:00:00Z"]) expect(open(t), t).toBe(false);
  });
  it("next open from Saturday noon is Monday 14 Dec 14:30Z; from Christmas Eve after close it is Mon 28 Dec", () => {
    expect(iso(nextOpenAfter(ORACLE, new Date("2026-12-12T12:30:00Z"))!)).toBe("2026-12-14T14:30:00.000Z");
    expect(iso(nextOpenAfter(ORACLE, new Date("2026-12-24T18:00:00Z"))!)).toBe("2026-12-28T14:30:00.000Z");
  });
  it("trading date is the New York date: 02:00Z and 04:59Z are still Mon 14, 05:00Z is Tue 15; in summer the edge moves to 04:00Z", () => {
    expect([tradingDateNY(new Date("2026-12-15T02:00:00Z")), tradingDateNY(new Date("2026-12-15T04:59:59.999Z")), tradingDateNY(new Date("2026-12-15T05:00:00Z"))])
      .toEqual(["2026-12-14", "2026-12-14", "2026-12-15"]);
    expect([tradingDateNY(new Date("2027-03-15T03:59:59.999Z")), tradingDateNY(new Date("2027-03-15T04:00:00Z"))]).toEqual(["2027-03-14", "2027-03-15"]);
    expect(tradingDateNY(new Date("2026-12-14T23:30:00Z"))).toBe("2026-12-14"); // 6:30 pm NY, 5:00 am IST next day
  });
  it("a calendar with an odd session (15:00Z to 19:00Z) is followed, nothing is assumed", () => {
    const odd: TradingDay[] = [{ date: "2026-12-14", openUtc: new Date("2026-12-14T15:00:00Z"), closeUtc: new Date("2026-12-14T19:00:00Z") }];
    expect([isOpenAt(odd, new Date("2026-12-14T14:45:00Z")), isOpenAt(odd, new Date("2026-12-14T16:00:00Z")), isOpenAt(odd, new Date("2026-12-14T19:00:00Z"))]).toEqual([false, true, false]);
    expect(iso(sweepTime(odd, "2026-12-14"))).toBe("2026-12-14T18:30:00.000Z");
    expect(isPastDeadline(odd, "2026-12-14", new Date("2026-12-14T18:59:59.999Z"))).toBe(false);
    expect(isPastDeadline(odd, "2026-12-14", new Date("2026-12-14T19:00:00.000Z"))).toBe(true);
  });
});

describe("[T-DLN-15, T-DLN-16] deadline instant and sweep time use that day's real close", () => {
  it("sweep is exactly 30 minutes before the close: normal day, early close, summer day", () => {
    expect(iso(sweepTime(ORACLE, "2026-12-16"))).toBe("2026-12-16T20:30:00.000Z"); // the spec 7.2 time, but derived
    expect(iso(sweepTime(ORACLE, "2026-12-24"))).toBe("2026-12-24T17:30:00.000Z"); // NOT 20:30Z (market closes 18:00Z)
    expect(iso(sweepTime(ORACLE, "2026-11-27"))).toBe("2026-11-27T17:30:00.000Z");
    expect(iso(sweepTime(ORACLE, "2027-03-16"))).toBe("2027-03-16T19:30:00.000Z");
  });
  it("the sweep happens before the close on every trading day of the calendar", () => {
    for (const d of ORACLE) { const s = sweepTime(ORACLE, d.date); expect(s < d.closeUtc && s > d.openUtc, d.date).toBe(true); }
  });
  it("sweep on a closed day is a typed error", () => {
    expect(() => sweepTime(ORACLE, "2026-12-25")).toThrow(expect.objectContaining({ code: "NOT_A_TRADING_DAY" }));
    expect(() => sweepTime(ORACLE, "2026-12-13")).toThrow();
  });
  it("past-deadline boundary at the close (Wed 16 Dec), a day later and one day before", () => {
    const p = (t: string) => isPastDeadline(ORACLE, "2026-12-16", new Date(t));
    expect([p("2026-12-16T14:30:00Z"), p("2026-12-16T20:59:59.999Z"), p("2026-12-16T21:00:00.000Z"), p("2026-12-17T14:35:00Z"), p("2026-12-15T21:30:00Z")]).toEqual([false, false, true, true, false]);
  });
  it("early-close deadline day: past at 18:00Z, not at 17:59:59.999Z", () => {
    expect([isPastDeadline(ORACLE, "2026-12-24", new Date("2026-12-24T17:59:59.999Z")), isPastDeadline(ORACLE, "2026-12-24", new Date("2026-12-24T18:00:00Z"))]).toEqual([false, true]);
  });
});

describe("trading-day helpers against the oracle", () => {
  it("isTradingDay agrees with the oracle for every date from 2 Nov 2026 to 31 Mar 2027", () => {
    const bad: string[] = [];
    for (let t = Date.UTC(2026, 10, 2); t <= Date.UTC(2027, 2, 31); t += 86_400_000) {
      const date = new Date(t).toISOString().slice(0, 10);
      if (isTradingDay(FIXTURE_CALENDAR, date) !== ORACLE_DATES.includes(date)) bad.push(date);
    }
    expect(bad).toEqual([]);
  });
  it("nextTradingDay and tradingDaysBetween", () => {
    expect([nextTradingDay(FIXTURE_CALENDAR, "2026-12-12"), nextTradingDay(FIXTURE_CALENDAR, "2026-12-24"), nextTradingDay(FIXTURE_CALENDAR, "2026-12-31"), nextTradingDay(FIXTURE_CALENDAR, "2026-12-14")])
      .toEqual(["2026-12-14", "2026-12-28", "2027-01-04", "2026-12-15"]);
    expect([tradingDaysBetween(FIXTURE_CALENDAR, "2026-12-14", "2026-12-18"), tradingDaysBetween(FIXTURE_CALENDAR, "2026-12-14", "2026-12-14"), tradingDaysBetween(FIXTURE_CALENDAR, "2026-12-18", "2026-12-14"),
      tradingDaysBetween(FIXTURE_CALENDAR, "2026-12-23", "2026-12-28")]).toEqual([5, 1, 0, 3]);
  });
  it("getTradingDay gives the day and refuses a closed one", () => {
    expect(getTradingDay(FIXTURE_CALENDAR, "2026-12-24").date).toBe("2026-12-24");
    expect(() => getTradingDay(FIXTURE_CALENDAR, "2026-12-25")).toThrow();
  });
});
