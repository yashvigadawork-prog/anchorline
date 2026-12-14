// QA helper (not a test). Run in a child process with TZ set; prints deadline and date results as JSON so
// the test can compare the output under Asia/Kolkata, UTC and America/New_York.
import { exitDeadlineDate, isOpenAt, nextOpenAfter, sweepTime, tradingDateNY } from "../../src/lib/market/calendar";
import { FIXTURE_CALENDAR as CAL } from "../../src/lib/market/fixtures";

const out = {
  deadlines: ["2026-12-14", "2026-12-17", "2026-12-18", "2026-12-23", "2026-12-24", "2026-12-30", "2027-03-12"].map((d) => [
    exitDeadlineDate(CAL, d, 3, "2026-12-18", true), exitDeadlineDate(CAL, d, 3, "2026-12-18", false),
  ]),
  dates: ["2026-12-15T02:00:00Z", "2026-12-15T04:59:59Z", "2026-12-15T05:00:00Z", "2027-03-15T03:59:59Z", "2027-03-15T04:00:00Z"].map((t) => tradingDateNY(new Date(t))),
  open: ["2026-12-14T14:29:59.999Z", "2026-12-14T14:30:00Z", "2026-12-14T20:59:59.999Z", "2026-12-14T21:00:00Z", "2026-12-24T17:59:59.999Z", "2026-12-24T18:00:00Z"].map((t) => isOpenAt(CAL, new Date(t))),
  sweep: ["2026-12-16", "2026-12-24", "2027-03-16"].map((d) => sweepTime(CAL, d).toISOString()),
  next: nextOpenAfter(CAL, new Date("2026-12-12T12:30:00Z"))?.toISOString(),
};
console.log(JSON.stringify(out));
