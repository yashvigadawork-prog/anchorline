// Step 3b-risk. Every worked example of docs/TRADING_POLICY.md section 6, one table row each (sub-cases split).
// Expected values are copied from the policy, never fitted to the code.
import { describe, expect, it } from "vitest";
import type { Account, Position } from "@/lib/broker/types";
import { FIXTURE_CALENDAR as CAL } from "@/lib/market/fixtures";
import { evaluateCap } from "@/lib/risk/cap";
import { evaluateBuy, runRiskChecks } from "@/lib/risk/engine";
import { decideExit, ruleChangeNeeded, stopPrice } from "@/lib/risk/exits";
import type { ActiveBrake, RefusalCode, RiskInput } from "@/lib/risk/types";
import { classifyChange } from "@/lib/rules/change";
import { deriveCapNumbers, mergeParams } from "@/lib/rules/derive";
import { type ActiveRules, type RuleParams, RuleParamsSchema } from "@/lib/rules/types";
import { STARTING_PARAMS } from "@/lib/rules/starting-params";

const V1: RuleParams = RuleParamsSchema.parse(STARTING_PARAMS);
const rulesOf = (p: RuleParams, custom: string[] = []): ActiveRules =>
  ({ versionId: 1, effectiveFrom: new Date(0), params: p, customInstructions: custom, derived: deriveCapNumbers(p) });
const OPEN = new Date("2026-12-14T14:30:00Z"); // Monday, NY 09:30
const NOW = new Date("2026-12-14T15:00:00Z");

interface Hold { sym: string; sector: string; value: number }
interface Pend { ticker: string; qty: number; price: number; sector: string }
interface State { equity: number; cash: number; holds: Hold[]; pend: Pend[] }
const P0: State = { equity: 100_000, cash: 100_000, holds: [], pend: [] };
const h = (sym: string, sector: string, value = 9200): Hold => ({ sym, sector, value });
const P1: State = {
  equity: 100_000, cash: 26_200, pend: [],
  holds: [h("T1", "Technology"), h("T2", "Technology"), h("T3", "Technology"), h("T4", "Health Care"), h("T5", "Health Care"),
    h("T6", "Financials"), h("T7", "Financials"), h("T8", "Energy", 9400)],
};
const P3: State = { ...P1, pend: [{ ticker: "T9", qty: 184, price: 50, sector: "Utilities" }] };
const P4: State = { ...P3, pend: [...P3.pend, { ticker: "T10", qty: 20, price: 50, sector: "Materials" }] };
const P5: State = { ...P1, pend: [{ ticker: "T9", qty: 8, price: 50, sector: "Technology" }] };
const PH = (equity: number): State => ({
  equity, cash: equity - 38_000, pend: [],
  holds: ["S1", "S2", "S3", "S4", "S5"].map((s, i) => h(s, `Sector${i}`, 7600)),
});

interface Opt {
  st?: State; tier?: "A" | "B" | "C"; trust?: number; price?: number; ticker?: string; decision?: number; adv?: number;
  rules?: ActiveRules; now?: Date; phase?: "decide" | "execute"; sector?: string; paper?: boolean; enabled?: boolean;
  link?: boolean; compliance?: "allowed" | "blocked" | "not_needed" | "unavailable"; planned?: number; accountAgeS?: number;
  base?: number | null; peak?: number | null; brakes?: ActiveBrake[]; tradingDayActive?: boolean; blocked?: string[];
}

function input(o: Opt): RiskInput {
  const st = o.st ?? P0, now = o.now ?? NOW, price = o.price ?? 50;
  const at = new Date(now.getTime() - (o.accountAgeS ?? 0) * 1000);
  const account: Account = { cash: st.cash, equity: st.equity, status: "ACTIVE", tradingBlocked: false, accountBlocked: false, fetchedAt: at };
  const positions: Position[] = st.holds.map((x) => ({ symbol: x.sym, side: "long", qty: x.value / 50, avgEntryPrice: 50, marketValue: x.value, currentPrice: 50, fetchedAt: at }));
  return {
    proposal: { tradeCode: "T", ticker: o.ticker ?? "NEW", tier: o.tier ?? "A", quantScore: 1, primaryEventId: 1, newsUrl: "https://x.test",
      linkVerified: o.link ?? true, decisionPrice: o.decision ?? price, trustUsed: o.trust ?? 0.9, compliance: o.compliance ?? "not_needed" },
    rules: o.rules ?? rulesOf(V1),
    recon: { status: "fresh", buysAllowed: true, account, positions, openOrders: [], freshAt: at, discrepancies: [] },
    market: { isOpen: true, minutesToOpen: -(now.getTime() - OPEN.getTime()) / 60_000, latestPrice: price, priceAt: now,
      avgDollarVolumeUsd: o.adv ?? 50_000_000, sector: o.sector ?? "Industrials", tradingDayActive: o.tradingDayActive ?? true,
      instrument: { assetClass: "us_equity", tradable: true, isEtf: false, exchange: "NYSE" } },
    switches: { paper: o.paper ?? true, tradingEnabled: o.enabled ?? true, dryRun: false, brakesOk: true },
    pendingBuys: st.pend, openTradeTickers: st.holds.map((x) => x.sym),
    sectorOfHeld: Object.fromEntries(st.holds.map((x) => [x.sym, x.sector])),
    blockedTickers: o.blocked ?? [], activeBrakes: o.brakes ?? [], now, phase: o.phase ?? "execute",
    equityRef: { baseEquity: o.base === undefined ? 100_000 : o.base, peakEquity: o.peak === undefined ? 100_000 : o.peak },
    plannedQty: o.planned,
  };
}

type Expect = { allow: number } | { refuse: RefusalCode };
const verdict = (r: ReturnType<typeof runRiskChecks>): Expect => (r.pass ? { allow: r.qty } : { refuse: r.code });
const run = (o: Opt) => verdict(runRiskChecks(input(o)));
const withQty = (o: Opt, qty: number) => verdict(evaluateBuy(input(o), qty));

const buy: [string, () => Expect, Expect][] = [
  ["W01", () => run({}), { allow: 160 }],
  ["W02", () => run({ tier: "B", trust: 0.7, price: 123.45 }), { allow: 42 }],
  ["W03", () => run({ tier: "C", trust: 0.3, price: 333 }), { allow: 4 }],
  ["W04", () => run({ tier: "C", trust: 0.3, price: 1000 }), { allow: 1 }],
  ["W05", () => run({ tier: "C", trust: 0.3, price: 999.99 }), { refuse: "min_trade_size" }],
  ["W06", () => run({ tier: "C", trust: 0.3, price: 1500.01 }), { refuse: "min_trade_size" }],
  ["W07", () => run({ trust: 0.95 }), { allow: 160 }],
  ["W08", () => run({ trust: 0.29 }), { refuse: "source_trust_low" }],
  ["W09", () => run({ paper: false }), { refuse: "paper_account" }],
  ["W10", () => run({ phase: "decide", tradingDayActive: false }), { refuse: "market_closed" }],
  ["W11a", () => run({ now: new Date("2026-12-14T14:35:00Z") }), { allow: 160 }],
  ["W11b", () => run({ now: new Date("2026-12-14T16:30:00Z") }), { allow: 160 }],
  ["W11c", () => run({ now: new Date("2026-12-14T16:30:01Z") }), { refuse: "outside_buy_window" }],
  ["W11d", () => run({ now: new Date("2026-12-14T14:34:59Z") }), { refuse: "outside_buy_window" }],
  ["W12", () => run({ enabled: false }), { refuse: "trading_disabled" }],
  ["W13", () => run({ rules: rulesOf({ ...V1, new_entries_paused: true }) }), { refuse: "entries_paused" }],
  ["W14", () => run({ link: false }), { refuse: "link_unverified" }],
  ["W15a", () => run({ accountAgeS: 120 }), { allow: 160 }],
  ["W15b", () => run({ accountAgeS: 121 }), { refuse: "stale_data" }],
  ["W16", () => withQty({}, 161), { refuse: "position_cap" }],
  ["W17", () => withQty({ ticker: "ABC", st: { ...P0, pend: [{ ticker: "ABC", qty: 50, price: 50, sector: "Industrials" }] } }, 120), { refuse: "position_cap" }],
  ["W18", () => withQty({ ticker: "ABC", st: { ...P0, pend: [{ ticker: "ABC", qty: 40, price: 50, sector: "Industrials" }] } }, 120), { refuse: "already_held" }],
  ["W19", () => withQty({ st: P3 }, 140), { allow: 140 }],
  ["W20", () => withQty({ st: P3 }, 141), { refuse: "cash_reserve" }],
  ["W21", () => withQty({ st: P1 }, 141), { allow: 141 }],
  ["W22", () => withQty({ st: P3 }, 20), { allow: 20 }],
  ["W23", () => withQty({ st: P4, ticker: "NEW2" }, 20), { refuse: "max_positions" }],
  ["W24", () => withQty({ st: P1, sector: "Technology" }, 48), { allow: 48 }],
  ["W25", () => withQty({ st: P1, sector: "Technology" }, 49), { refuse: "sector_cap" }],
  ["W26", () => withQty({ st: P5, sector: "Technology" }, 48), { refuse: "sector_cap" }],
  ["W27", () => run({ ticker: "XYZ", rules: rulesOf({ ...V1, blocked_tickers: ["XYZ"] }) }), { refuse: "ticker_blocked" }],
  ["W28", () => run({ sector: "Energy", rules: rulesOf({ ...V1, blocked_sectors: ["Energy"] }) }), { refuse: "sector_blocked" }],
  ["W29", () => run({ st: PH(98_000) }), { refuse: "halt_daily_loss" }],
  ["W30", () => run({ st: PH(98_000.01) }), { allow: 156 }],
  ["W31", () => run({ st: PH(96_600), base: 98_000, peak: 105_000 }), { refuse: "halt_drawdown" }],
  ["W32", () => run({ st: PH(96_600.01), base: 98_000, peak: 105_000 }), { allow: 154 }],
  ["W33a", () => run({ st: PH(99_500), now: new Date("2026-12-14T15:15:00Z"),
    brakes: [{ id: 1, brake: "halt", at: new Date("2026-12-14T15:00:00Z"), detail: { kind: "daily_loss" } }] }), { refuse: "halt_daily_loss" }],
  ["W33b", () => run({ st: PH(99_500), now: new Date("2026-12-15T15:00:00Z"), base: 99_500, phase: "decide",
    brakes: [{ id: 1, brake: "halt", at: new Date("2026-12-14T15:00:00Z"), detail: { kind: "daily_loss" } }] }), { allow: 159 }],
  ["W34", () => run({ price: 5, adv: 20_000_000 }), { allow: 1600 }],
  ["W35", () => run({ price: 4.99 }), { refuse: "min_price" }],
  ["W36", () => run({ adv: 19_999_999.99 }), { refuse: "min_liquidity" }],
  ["W37", () => run({ decision: 100, price: 103, planned: 80 }), { allow: 77 }],
  ["W38", () => run({ decision: 100, price: 103.01, planned: 80 }), { refuse: "price_moved" }],
  ["W39", () => run({ decision: 100, price: 97, planned: 80 }), { allow: 80 }],
  ["W40", () => run({ rules: rulesOf(V1, ["no defence companies"]), compliance: "blocked" }), { refuse: "custom_instruction" }],
  ["W41", () => run({ rules: rulesOf(V1, ["no defence companies"]), compliance: "unavailable" }), { refuse: "compliance_unavailable" }],
  ["W42", () => run({ compliance: "not_needed" }), { allow: 160 }],
];

const bareExit = (o: Partial<Parameters<typeof decideExit>[0]> = {}) => decideExit({
  entryAvgFill: 50, stopPriceAtBroker: null, stopFilledAtBroker: false, latestPrice: 50, rules: rulesOf(V1),
  cap: { action: "hold", hardBreach: false }, liquidateAll: false, ruleChange: false, adverseNews: false,
  entryDate: "2026-12-14", calendar: CAL, pilotEndDate: "2026-12-18", closeAllAtPilotEnd: true, now: NOW, ...o,
});
const cap = (held: number, equity: number, pend = 0, age = 0) => evaluateCap({ heldValue: held, pendingBuyValue: pend, equity, rules: rulesOf(V1), dataAgeMs: age });
const capRes = (c: ReturnType<typeof cap>) => (c.action === "sell" ? `sell${c.hardBreach ? "+breach" : ""}` : c.action);
const T = (r: ReturnType<typeof classifyChange>) => r.tier;

describe("TRADING_POLICY section 6: buy checks (W01 to W42)", () => {
  it.each(buy)("%s", (_id, f, want) => expect(f()).toEqual(want));
  it("W43: eleven tier B proposals in a plan, each approved buy counts as pending for the next", () => {
    const pend: Pend[] = [];
    const out: Expect[] = [];
    for (let i = 0; i < 11; i++) {
      const r = runRiskChecks(input({ st: { ...P0, pend }, ticker: `N${i}`, tier: "B", sector: `Sec${i}` }));
      out.push(verdict(r));
      if (r.pass) pend.push({ ticker: `N${i}`, qty: r.qty, price: 50, sector: `Sec${i}` });
    }
    expect(out.slice(0, 10)).toEqual(Array(10).fill({ allow: 120 }));
    expect(out[10]).toEqual({ refuse: "max_positions" });
    expect(100_000 - pend.reduce((a, p) => a + p.qty * p.price, 0)).toBe(40_000);
  });
});

describe("TRADING_POLICY section 6: cap protection and exits (C, X)", () => {
  it.each([
    ["C01", cap(9400, 100_000), "hold"],
    ["C02", cap(9500, 100_000), "sell"],
    ["C03", cap(10_000, 100_000), "sell"], // exactly the limit: sells, not a breach
    ["C04", cap(10_001, 100_000), "sell+breach"],
    ["C05b", cap(10_000, 102_000), "sell"],
    ["C05a", cap(9600, 101_600), "hold"],
    ["C06a", cap(8000, 84_210.52), "sell"],
    ["C06b", cap(8000, 84_210.53), "hold"],
    ["C07", cap(9075, 101_575, 605), "sell"],
    ["C07 without the pending part would hold", cap(9075, 101_575), "hold"],
    ["C08", cap(9000, 100_000, 0, 150_000), "stale"],
  ])("%s", (_id, c, want) => expect(capRes(c)).toBe(want));
  it("C03/C04 flags and C07 cancels the pending remainder", () => {
    expect(cap(10_000, 100_000)).toMatchObject({ hardBreach: false });
    expect(cap(9075, 101_575, 605)).toMatchObject({ cancelPendingBuy: true });
  });
  it("C05: gap-up to 60.00 holds on the cap but sells take_profit; at 62.50 cap_protection beats take_profit", () => {
    expect(bareExit({ latestPrice: 60, cap: cap(9600, 101_600) })).toBe("take_profit");
    expect(bareExit({ latestPrice: 62.5, cap: cap(10_000, 102_000) })).toBe("cap_protection");
  });
  it("X01: stop 50.28 (ceil), backup sells at 50.28 and holds at 50.29; target 55.52 sells, 55.51 holds", () => {
    expect(stopPrice(52.37, 4)).toBe(50.28);
    const o = { entryAvgFill: 52.37 };
    expect(bareExit({ ...o, latestPrice: 50.28 })).toBe("stop_loss");
    expect(bareExit({ ...o, latestPrice: 50.29 })).toBeNull();
    expect(bareExit({ ...o, latestPrice: 55.51 })).toBeNull();
    expect(bareExit({ ...o, latestPrice: 55.52 })).toBe("take_profit");
  });
  it("C09: the failed-sell case is gate and state behaviour, not pure code (no row here; see gate tests)", () => {
    expect(true).toBe(true);
  });
});

describe("TRADING_POLICY section 6: rule changes (K01 to K07)", () => {
  const at = (L: number) => mergeParams(V1, { hard_cap_pct: L });
  it("K01 v1: T 9.5, N 8", () => expect(deriveCapNumbers(V1)).toMatchObject({ capExitTriggerPct: 9.5, buyLimitPct: 8 }));
  it("K02 limit 6%: T 5.5, N 4; X 7.2% sold rule_change, Y 5.4% kept; tier A buys 80 shares", () => {
    const r = rulesOf(at(6));
    expect(r.derived).toMatchObject({ capExitTriggerPct: 5.5, buyLimitPct: 4 });
    const base = { sector: null, equity: 100_000, rules: r, deadlineDate: "2026-12-16", today: "2026-12-14", entryDate: "2026-12-14", calendar: CAL, closeAll: true };
    expect(ruleChangeNeeded({ ...base, ticker: "X", positionValue: 7200 })).toBe(true);
    expect(ruleChangeNeeded({ ...base, ticker: "Y", positionValue: 5400 })).toBe(false);
    expect(run({ rules: r })).toEqual({ allow: 80 });
  });
  it("K03 limit back to 10 from 6: Tier 2, then T 9.5 and N 8", () => {
    expect(T(classifyChange(at(6), { hard_cap_pct: 10 }))).toBe(2);
    expect(deriveCapNumbers(mergeParams(at(6), { hard_cap_pct: 10 }))).toMatchObject({ capExitTriggerPct: 9.5, buyLimitPct: 8 });
  });
  it("K04 new buys up to 9% inside a 10% limit is never allowed", () => expect(T(classifyChange(V1, { max_position_pct: 9 }))).toBe(4));
  it("K05 limit 15: Tier 3, T 14.5, N 13", () => {
    expect(T(classifyChange(V1, { hard_cap_pct: 15 }))).toBe(3);
    expect(deriveCapNumbers(mergeParams(V1, { hard_cap_pct: 15 }))).toMatchObject({ capExitTriggerPct: 14.5, buyLimitPct: 13 });
  });
  it("K06 limit 20: Tier 3, T 19.5, N 18; 20.01 never", () => {
    expect(T(classifyChange(V1, { hard_cap_pct: 20 }))).toBe(3);
    expect(deriveCapNumbers(mergeParams(V1, { hard_cap_pct: 20 }))).toMatchObject({ capExitTriggerPct: 19.5, buyLimitPct: 18 });
    expect(T(classifyChange(V1, { hard_cap_pct: 20.01 }))).toBe(4);
  });
  it("K07 limit 3: T 2.5, N 1.0; E 100,000 buys 20; E 99,000 gives 19 shares and is refused (min_trade_size)", () => {
    const r = rulesOf(at(3));
    expect(r.derived).toMatchObject({ capExitTriggerPct: 2.5, buyLimitPct: 1 });
    expect(run({ rules: r })).toEqual({ allow: 20 });
    expect(run({ rules: r, st: { ...P0, equity: 99_000, cash: 99_000 } })).toEqual({ refuse: "min_trade_size" });
  });
});
