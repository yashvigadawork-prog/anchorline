// Clock and trading-calendar contracts (spec Part 6.2, 7.2, 8.4, decision D1).
// Types and signatures only. The calendar functions are implemented and tested in Step 3+.

/** A calendar date in New York (exchange) time, "YYYY-MM-DD". */
export type IsoDate = string;

/** The only source of "now" for jobs. Production: SystemClock. Tests and simulation: FakeClock. */
export interface Clock {
  now(): Date;
  /** Waits. A FakeClock advances its time instantly instead, so retry tests take no real time. */
  sleep(ms: number): Promise<void>;
}

export interface FakeClock extends Clock {
  set(at: Date): void;
  advance(ms: number): void;
}

/** One trading session from Alpaca's calendar, converted to UTC instants by the broker adapter. */
export interface TradingDay {
  date: IsoDate;
  openUtc: Date;
  closeUtc: Date; // early-close days have an earlier close; never assume 21:00 UTC (Part 7.2)
}

/**
 * Pure functions over a calendar list loaded from BrokerAdapter.getCalendar (never a hard-coded date list).
 * `calendar` is sorted by date and covers every date asked about; a date outside it throws ConfigError
 * (never a guess). A date not in `calendar` is not a trading day.
 */
export type IsTradingDay = (calendar: readonly TradingDay[], date: IsoDate) => boolean;

/** The first trading day strictly after `date` (`date` itself may be a non-trading day). */
export type NextTradingDay = (calendar: readonly TradingDay[], date: IsoDate) => IsoDate;

/** Trading days in [from, to], both ends included. Same trading day = 1. `to` before `from` = 0. */
export type TradingDaysBetween = (calendar: readonly TradingDay[], from: IsoDate, to: IsoDate) => number;

/**
 * D1: the entry day is day 1; the exit deadline is the close of trading day `maxHoldDays`.
 * Example (maxHoldDays 3): Monday entry -> Wednesday. Weekends and holidays are skipped.
 * Part 8.4: if `closeAllAtPilotEnd` and `pilotEndDate` is set and `entryDate <= pilotEndDate`,
 * the deadline is never later than `pilotEndDate`. Trades opened after it are not capped by it (D9).
 * `entryDate` must be a trading day; otherwise ConfigError.
 */
export type ExitDeadlineDate = (
  calendar: readonly TradingDay[],
  entryDate: IsoDate,
  maxHoldDays: number,
  pilotEndDate: IsoDate | undefined,
  closeAllAtPilotEnd: boolean,
) => IsoDate;
