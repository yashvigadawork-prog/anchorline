// Halts (policy section 4). Pure. Latching comes from active brake rows: the caller trips a brake when
// `newlyTripped` is non-empty (daily: cleared at the next trading day; drawdown: only a person clears it).
import { tradingDateNY } from "@/lib/market/calendar";
import type { RuleParams } from "@/lib/rules/types";
import { cents, atLeast } from "./money";
import type { ActiveBrake } from "./types";

export interface HaltState {
  dailyLoss: boolean; drawdown: boolean;
  dailyLossPct: number | null; drawdownPct: number | null; // for messages only, never compared
  newlyTripped: ("daily_loss" | "drawdown")[];
}

const kindOf = (b: ActiveBrake): string | null => {
  const d = b.detail as { kind?: unknown } | null;
  return b.brake === "halt" && d && typeof d === "object" && typeof d.kind === "string" ? d.kind : null;
};

/** Daily halt: (B - E) / B >= pct (exactly 2.00% halts). Drawdown: (P - E) / P >= pct, P = max(peak, E). */
export function evaluateHalts(a: {
  equity: number; baseEquity: number | null; peakEquity: number | null;
  params: Pick<RuleParams, "daily_loss_halt_pct" | "drawdown_halt_pct">; activeBrakes: readonly ActiveBrake[]; now: Date;
}): HaltState {
  const E = cents(a.equity);
  const today = tradingDateNY(a.now);
  // A daily latch belongs to the trading day it was set on; the next day starts fresh.
  const latchedDaily = a.activeBrakes.some((b) => kindOf(b) === "daily_loss" && tradingDateNY(b.at) === today);
  const latchedDraw = a.activeBrakes.some((b) => kindOf(b) === "drawdown");
  const B = a.baseEquity === null ? null : cents(a.baseEquity);
  const P = Math.max(a.peakEquity === null ? 0 : cents(a.peakEquity), E);
  const dailyNow = B !== null && B > 0 && atLeast(B - E, B, a.params.daily_loss_halt_pct);
  const drawNow = P > 0 && atLeast(P - E, P, a.params.drawdown_halt_pct);
  const newlyTripped: HaltState["newlyTripped"] = [];
  if (dailyNow && !latchedDaily) newlyTripped.push("daily_loss");
  if (drawNow && !latchedDraw) newlyTripped.push("drawdown");
  return {
    dailyLoss: dailyNow || latchedDaily, drawdown: drawNow || latchedDraw,
    dailyLossPct: B ? ((B - E) / B) * 100 : null, drawdownPct: P ? ((P - E) / P) * 100 : null, newlyTripped,
  };
}
