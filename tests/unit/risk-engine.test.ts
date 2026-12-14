// Step 3b-risk: boundaries, ceilings, cash-not-buying-power, exit priority and deadlines, tier classification.
import { describe, expect, it } from "vitest";
import { FIXTURE_CALENDAR as CAL } from "@/lib/market/fixtures";
import { evaluateHalts } from "@/lib/risk/halts";
import { deadlineFor, decideExit } from "@/lib/risk/exits";
import { riskEventRows } from "@/lib/risk/engine";
import { sizeQty } from "@/lib/risk/sizing";
import { classifyChange } from "@/lib/rules/change";
import { checkCeilings, deriveCapNumbers, mergeParams } from "@/lib/rules/derive";
import { type ActiveRules, type RuleParams, RuleParamsSchema } from "@/lib/rules/types";
import { STARTING_PARAMS } from "@/lib/rules/starting-params";

const V1: RuleParams = RuleParamsSchema.parse(STARTING_PARAMS);
const rules = (p: RuleParams): ActiveRules => ({ versionId: 1, effectiveFrom: new Date(0), params: p, customInstructions: [], derived: deriveCapNumbers(p) });
const tier = (patch: Partial<RuleParams>, cur: RuleParams = V1) => classifyChange(cur, patch).tier;

describe("ceilings", () => {
  it("v1 is inside every ceiling", () => expect(checkCeilings(V1)).toEqual({ ok: true }));
  it.each([
    [{ hard_cap_pct: 20.01 }], [{ hard_cap_pct: 20, max_position_pct: 18.01 }], [{ stop_loss_pct: 10.01 }],
    [{ max_hold_trading_days: 6 }], [{ cash_reserve_pct: 1.99 }], [{ max_open_positions: 21 }],
    [{ max_position_pct: 8.01 }], // above limit - 2.0
  ])("breach %j is refused", (patch) => {
    expect(checkCeilings({ ...V1, ...patch }).ok).toBe(false);
  });
  it("equal to a ceiling passes", () => {
    expect(checkCeilings(mergeParams(V1, { hard_cap_pct: 20 }))).toEqual({ ok: true });
    expect(checkCeilings({ ...V1, cash_reserve_pct: 2, max_open_positions: 20, max_hold_trading_days: 5, stop_loss_pct: 10 }).ok).toBe(true);
  });
  it("the sell trigger cannot be patched", () => expect(tier({ cap_exit_trigger_pct: 9.9 })).toBe(4));
});

describe("tier classification boundaries (policy section 1)", () => {
  it.each([
    [{ cash_reserve_pct: 5 }, 2], [{ cash_reserve_pct: 4.99 }, 3], [{ cash_reserve_pct: 2 }, 3], [{ cash_reserve_pct: 1.99 }, 4], [{ cash_reserve_pct: 12 }, 1],
    [{ max_hold_trading_days: 3 }, 1], [{ max_hold_trading_days: 2 }, 1], [{ max_hold_trading_days: 4 }, 3], [{ max_hold_trading_days: 5 }, 3], [{ max_hold_trading_days: 6 }, 4],
    [{ max_open_positions: 20 }, 2], [{ max_open_positions: 21 }, 4], [{ max_open_positions: 9 }, 1],
    [{ hard_cap_pct: 9 }, 1], [{ hard_cap_pct: 10.01 }, 3], [{ hard_cap_pct: 20 }, 3], [{ hard_cap_pct: 20.01 }, 4],
    [{ stop_loss_pct: 3 }, 1], [{ stop_loss_pct: 10 }, 2], [{ stop_loss_pct: 10.01 }, 4],
    [{ take_profit_pct: 20 }, 1], [{ daily_loss_halt_pct: 3 }, 4], [{ drawdown_halt_pct: 7 }, 1],
    [{ blocked_tickers: ["AAA"] }, 1], [{ new_entries_paused: true }, 1], [{ max_sector_pct: 40 }, 2], [{ max_sector_pct: 20 }, 1],
  ] as [Partial<RuleParams>, number][])("%j is tier %i", (patch, want) => expect(tier(patch)).toBe(want));
  it("removing a blocked ticker is Tier 2", () => expect(tier({ blocked_tickers: [] }, { ...V1, blocked_tickers: ["AAA"] })).toBe(2));
  it("with L 14.5 in force: stop 8 gives exactly 1.00% (Tier 2), 8.01 gives Tier 3", () => {
    const cur = { ...mergeParams(V1, { hard_cap_pct: 14.5 }), stop_loss_pct: 4 };
    expect(tier({ stop_loss_pct: 8 }, cur)).toBe(2);
    expect(tier({ stop_loss_pct: 8.01 }, cur)).toBe(3);
  });
  it("a mixed email takes the highest tier", () => expect(classifyChange(V1, { stop_loss_pct: 3, hard_cap_pct: 15 }).tier).toBe(3));
});

describe("sizing", () => {
  it("uses equity and cash, never buying power", () => {
    const base = { tier: "A" as const, trust: 0.9, price: 50, rules: rules(V1) };
    expect(sizeQty({ ...base, equity: 100_000 })).toBe(160);
    expect(sizeQty({ ...base, equity: 0 })).toBe(0);
    expect(sizeQty({ ...base, equity: 100_000, price: 0 })).toBe(0);
  });
  it("never increases a planned size", () => expect(sizeQty({ tier: "A", trust: 0.9, equity: 100_000, price: 40, rules: rules(V1), plannedQty: 80 })).toBe(80));
});

describe("halts", () => {
  const p = { daily_loss_halt_pct: 2, drawdown_halt_pct: 8 };
  const at = new Date("2026-12-14T15:00:00Z");
  it("exactly 2.00% and 8.00% halt; one cent less does not", () => {
    expect(evaluateHalts({ equity: 98_000, baseEquity: 100_000, peakEquity: 100_000, params: p, activeBrakes: [], now: at })).toMatchObject({ dailyLoss: true, newlyTripped: ["daily_loss"] });
    expect(evaluateHalts({ equity: 98_000.01, baseEquity: 100_000, peakEquity: 100_000, params: p, activeBrakes: [], now: at }).dailyLoss).toBe(false);
    expect(evaluateHalts({ equity: 92_000, baseEquity: null, peakEquity: 100_000, params: p, activeBrakes: [], now: at }).drawdown).toBe(true);
    expect(evaluateHalts({ equity: 92_000.01, baseEquity: null, peakEquity: 100_000, params: p, activeBrakes: [], now: at }).drawdown).toBe(false);
  });
  it("a drawdown latch stays on a later day and after recovery; an already latched halt trips nothing new", () => {
    const b = [{ id: 1, brake: "halt" as const, at: new Date("2026-12-10T15:00:00Z"), detail: { kind: "drawdown" } }];
    expect(evaluateHalts({ equity: 100_000, baseEquity: 100_000, peakEquity: 100_000, params: p, activeBrakes: b, now: at })).toMatchObject({ drawdown: true, newlyTripped: [] });
  });
});

describe("exit priority and deadlines (policy section 5)", () => {
  const NOW = new Date("2026-12-14T15:00:00Z");
  const base = {
    entryAvgFill: 50, stopPriceAtBroker: null, stopFilledAtBroker: false, latestPrice: 50, rules: rules(V1),
    cap: { action: "sell" as const, reason: "cap_protection" as const, hardBreach: false, cancelPendingBuy: false },
    liquidateAll: true, ruleChange: true, adverseNews: true, entryDate: "2026-12-14", calendar: CAL,
    pilotEndDate: "2026-12-18", closeAllAtPilotEnd: true, now: NOW,
  };
  it("walks the priority list from the top", () => {
    const o = { ...base, latestPrice: 40 };
    expect(decideExit({ ...o, stopFilledAtBroker: true })).toBe("stop_loss");
    expect(decideExit(o)).toBe("halt");
    expect(decideExit({ ...o, liquidateAll: false })).toBe("rule_change");
    expect(decideExit({ ...o, liquidateAll: false, ruleChange: false })).toBe("cap_protection");
    const hold = { action: "hold" as const, hardBreach: false as const };
    const n = { ...o, liquidateAll: false, ruleChange: false, cap: hold };
    expect(decideExit(n)).toBe("stop_loss");
    expect(decideExit({ ...n, latestPrice: 60 })).toBe("take_profit");
    expect(decideExit({ ...n, latestPrice: 50 })).toBe("adverse_news");
    expect(decideExit({ ...n, latestPrice: 50, adverseNews: false })).toBeNull();
  });
  it("time_limit fires from the sweep time of the deadline day, and at once once it has passed", () => {
    const n = { ...base, liquidateAll: false, ruleChange: false, adverseNews: false, cap: { action: "hold" as const, hardBreach: false as const }, pilotEndDate: undefined, closeAllAtPilotEnd: false };
    expect(decideExit({ ...n, now: new Date("2026-12-16T20:29:00Z") })).toBeNull(); // Wed 16:00 NY close = 21:00 UTC, sweep 20:30
    expect(decideExit({ ...n, now: new Date("2026-12-16T20:30:00Z") })).toBe("time_limit");
    expect(decideExit({ ...n, now: new Date("2026-12-17T15:00:00Z") })).toBe("time_limit");
  });
  it.each([
    ["2026-12-14", "2026-12-16", "time_limit"], ["2026-12-16", "2026-12-18", "time_limit"], ["2026-12-17", "2026-12-18", "pilot_end"],
    ["2026-12-18", "2026-12-18", "pilot_end"],
  ])("entry %s -> %s %s (pilot end 18 Dec)", (entry, date, code) => expect(deadlineFor(CAL, entry, 3, "2026-12-18", true)).toEqual({ date, code }));
  it.each([["2026-12-23", "2026-12-28"], ["2026-12-11", "2026-12-15"]])("without a pilot cap %s -> %s", (entry, date) =>
    expect(deadlineFor(CAL, entry, 3, undefined, false).date).toBe(date));
});

describe("risk_events rows", () => {
  it("one row, rule_id is the code, the other failures stay in detail", async () => {
    const { runRiskChecks } = await import("@/lib/risk/engine");
    // a minimal failing input: no recon (stale) also fails R05/R06
    const r = runRiskChecks({ proposal: { ticker: "AB", tier: "A", trustUsed: 0.9, linkVerified: true, decisionPrice: 1, compliance: "not_needed" },
      rules: rules(V1), recon: null, market: { isOpen: true, minutesToOpen: -10, latestPrice: 10, priceAt: new Date(), avgDollarVolumeUsd: 1e9, sector: null, tradingDayActive: true, instrument: null },
      switches: { paper: true, tradingEnabled: true, dryRun: false, brakesOk: true }, pendingBuys: [], openTradeTickers: [], sectorOfHeld: {}, blockedTickers: [],
      activeBrakes: [], now: new Date(), phase: "execute", equityRef: { baseEquity: null, peakEquity: null } } as never);
    expect(r.pass).toBe(false);
    const rows = riskEventRows(null, "AB", r, new Date());
    expect(rows).toHaveLength(1);
    expect(rows[0].rule_id).toBe("stale_data");
    expect(rows[0].detail).toContain("also failed");
  });
});
