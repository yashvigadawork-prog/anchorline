// Exit decision (policy section 5, spec 8.4). Pure. One sale, one stored code, fixed priority.
import { exitDeadlineDate, sweepTime, tradingDateNY } from "@/lib/market/calendar";
import type { IsoDate, TradingDay } from "@/lib/market/types";
import type { ActiveRules } from "@/lib/rules/types";
import type { CapDecision } from "./cap";
import { cents } from "./money";

export type ExitCode = "time_limit" | "stop_loss" | "take_profit" | "adverse_news" | "rule_change" | "cap_protection" | "halt" | "pilot_end";

/** Stop price: the loss at the stop is never wider than the stop %, so round UP to the cent. Integer maths. */
export function stopPrice(entryAvgFill: number, stopPct: number): number {
  const a = cents(entryAvgFill) * (10_000 - Math.round(stopPct * 100));
  return Math.ceil(a / 10_000) / 100;
}

/** Natural D1 deadline, and whether the pilot-end cap moved it (then the code is pilot_end). */
export function deadlineFor(cal: readonly TradingDay[], entryDate: IsoDate, hold: number, pilotEnd: IsoDate | undefined, closeAll: boolean) {
  const date = exitDeadlineDate(cal, entryDate, hold, pilotEnd, closeAll);
  const natural = exitDeadlineDate(cal, entryDate, hold, undefined, false);
  return { date, code: (date !== natural ? "pilot_end" : "time_limit") as ExitCode };
}

/** D6: a new rule makes a held position non-compliant. */
export function ruleChangeNeeded(a: {
  ticker: string; sector: string | null; positionValue: number; equity: number; rules: ActiveRules; deadlineDate: IsoDate; today: IsoDate;
  entryDate: IsoDate; calendar: readonly TradingDay[]; pilotEndDate?: IsoDate; closeAll: boolean;
}): boolean {
  const p = a.rules.params, up = (xs: string[]) => xs.map((x) => x.toUpperCase());
  if (up(p.blocked_tickers).includes(a.ticker.toUpperCase())) return true;
  if (up(p.blocked_sectors).includes((a.sector ?? "Unknown").toUpperCase())) return true;
  if (cents(a.positionValue) * 10_000 >= Math.round(a.rules.derived.capExitTriggerPct * 100) * cents(a.equity)) return true;
  const d = deadlineFor(a.calendar, a.entryDate, p.max_hold_trading_days, a.pilotEndDate, a.closeAll).date;
  return a.today > d;
}

export interface ExitInput {
  entryAvgFill: number; stopPriceAtBroker: number | null; stopFilledAtBroker: boolean;
  latestPrice: number | null; rules: ActiveRules;
  cap: CapDecision; liquidateAll: boolean; ruleChange: boolean; adverseNews: boolean;
  entryDate: IsoDate; calendar: readonly TradingDay[]; pilotEndDate?: IsoDate; closeAllAtPilotEnd: boolean; now: Date;
}

/** Returns the exit code, or null to keep the position. Priority: policy section 5 "two in the same run". */
export function decideExit(i: ExitInput): ExitCode | null {
  if (i.stopFilledAtBroker) return "stop_loss";
  if (i.liquidateAll) return "halt";
  if (i.ruleChange) return "rule_change";
  if (i.cap.action === "sell") return "cap_protection";
  const px = i.latestPrice === null ? null : cents(i.latestPrice);
  const stopC = cents(i.stopPriceAtBroker ?? stopPrice(i.entryAvgFill, i.rules.params.stop_loss_pct));
  if (px !== null && px <= stopC) return "stop_loss"; // backup for a stop that did not trigger
  const entryC = cents(i.entryAvgFill), tp = Math.round(i.rules.params.take_profit_pct * 100);
  if (px !== null && px * 10_000 >= entryC * (10_000 + tp)) return "take_profit";
  if (i.adverseNews) return "adverse_news";
  const dl = deadlineFor(i.calendar, i.entryDate, i.rules.params.max_hold_trading_days, i.pilotEndDate, i.closeAllAtPilotEnd);
  const today = tradingDateNY(i.now);
  const due = today > dl.date || (today === dl.date && i.now >= sweepTime(i.calendar, dl.date));
  return due ? dl.code : null;
}
