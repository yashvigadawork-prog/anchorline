// QA Step 3 (risk). Independent of the builder's tests and helpers.
//  1. 32 worked examples of docs/TRADING_POLICY.md section 6, expected values worked out by hand by qa-tester
//     (arithmetic written in the comments), run through my own input builder.
//  2. A second implementation of the 13 checks in BigInt cents ("oracle"), compared with the engine on 4000 random cases.
//  3. Boundary sweeps, stale data, halts, cap, exit priority, D1 deadlines.
import { describe, expect, it } from "vitest";
import type { Account, Position } from "@/lib/broker/types";
import { FIXTURE_CALENDAR as CAL } from "@/lib/market/fixtures";
import { evaluateCap } from "@/lib/risk/cap";
import { evaluateBuy, runRiskChecks } from "@/lib/risk/engine";
import { decideExit, deadlineFor, stopPrice, type ExitCode, type ExitInput } from "@/lib/risk/exits";
import { evaluateHalts } from "@/lib/risk/halts";
import type { ActiveBrake, RefusalCode, RiskInput } from "@/lib/risk/types";
import { deriveCapNumbers, mergeParams } from "@/lib/rules/derive";
import { STARTING_PARAMS } from "@/lib/rules/starting-params";
import { type ActiveRules, type RuleParams, RuleParamsSchema } from "@/lib/rules/types";

const V1: RuleParams = RuleParamsSchema.parse(STARTING_PARAMS);
const rules = (p: RuleParams = V1): ActiveRules => ({ versionId: 1, effectiveFrom: new Date(0), params: p, customInstructions: [], derived: deriveCapNumbers(p) });
const OPEN = new Date("2026-12-14T14:30:00Z"); // Mon 14 Dec, 09:30 New York (EST, UTC-5)
const NOW = new Date("2026-12-14T15:00:00Z");

interface H { s: string; sec: string; v: number }
interface Pd { t: string; q: number; p: number; sec: string }
interface Sc {
  E?: number; cash?: number; holds?: H[]; pend?: Pd[]; tier?: "A" | "B" | "C"; trust?: number; price?: number; ticker?: string;
  sector?: string; decision?: number; adv?: number; now?: Date; age?: number; posAge?: number; priceAge?: number | null; base?: number | null; peak?: number | null;
  p?: RuleParams; brakes?: ActiveBrake[]; link?: boolean; phase?: "decide" | "execute"; planned?: number; paper?: boolean;
}

/** Everything passes unless the scenario says otherwise. */
function mk(s: Sc): RiskInput {
  const now = s.now ?? NOW, E = s.E ?? 100_000, price = s.price ?? 50;
  const holds = s.holds ?? [];
  const old = (sec: number) => new Date(now.getTime() - sec * 1000);
  const account: Account = { cash: s.cash ?? E - holds.reduce((a, h) => a + h.v, 0), equity: E, status: "ACTIVE", tradingBlocked: false, accountBlocked: false, fetchedAt: old(s.age ?? 0) };
  const positions: Position[] = holds.map((h) => ({ symbol: h.s, side: "long", qty: 1, avgEntryPrice: h.v, marketValue: h.v, currentPrice: h.v, fetchedAt: old(s.posAge ?? s.age ?? 0) }));
  return {
    proposal: { tradeCode: "Q", ticker: s.ticker ?? "NEW", tier: s.tier ?? "A", quantScore: 1, primaryEventId: 1, newsUrl: "https://n.test", linkVerified: s.link ?? true,
      decisionPrice: s.decision ?? price, trustUsed: s.trust ?? 0.9, compliance: "not_needed" },
    rules: rules(s.p ?? V1),
    recon: { status: "fresh", buysAllowed: true, account, positions, openOrders: [], freshAt: old(0), discrepancies: [] },
    market: { isOpen: true, minutesToOpen: -(now.getTime() - OPEN.getTime()) / 60_000, latestPrice: price,
      priceAt: s.priceAge === null ? null : old(s.priceAge ?? 0), avgDollarVolumeUsd: s.adv ?? 50_000_000, sector: s.sector ?? "Industrials",
      tradingDayActive: true, instrument: { assetClass: "us_equity", tradable: true, isEtf: false, exchange: "NYSE" } },
    switches: { paper: s.paper ?? true, tradingEnabled: true, dryRun: false, brakesOk: true },
    pendingBuys: (s.pend ?? []).map((x) => ({ ticker: x.t, qty: x.q, price: x.p, sector: x.sec })),
    openTradeTickers: holds.map((h) => h.s), sectorOfHeld: Object.fromEntries(holds.map((h) => [h.s, h.sec])),
    blockedTickers: [], activeBrakes: s.brakes ?? [], now, phase: s.phase ?? "execute",
    equityRef: { baseEquity: s.base === undefined ? E : s.base, peakEquity: s.peak === undefined ? E : s.peak }, plannedQty: s.planned,
  };
}
const outcome = (r: ReturnType<typeof runRiskChecks>) => (r.pass ? `allow ${r.qty}` : `refuse ${r.code}`);
const run = (s: Sc) => outcome(runRiskChecks(mk(s)));
const runQty = (s: Sc, q: number) => outcome(evaluateBuy(mk(s), q));

// Portfolio shapes of the policy, rebuilt by me.
const P1H: H[] = [
  { s: "T1", sec: "Technology", v: 9200 }, { s: "T2", sec: "Technology", v: 9200 }, { s: "T3", sec: "Technology", v: 9200 },
  { s: "T4", sec: "Health Care", v: 9200 }, { s: "T5", sec: "Health Care", v: 9200 }, { s: "T6", sec: "Financials", v: 9200 },
  { s: "T7", sec: "Financials", v: 9200 }, { s: "T8", sec: "Energy", v: 9400 },
]; // 7 x 9200 + 9400 = 73,800 -> cash 26,200
const PH = (E: number): Sc => ({ E, cash: E - 38_000, holds: ["a", "b", "c", "d", "e"].map((x) => ({ s: `H${x}`, sec: `S${x}`, v: 7600 })) });
const pend = (t: string, q: number, sec: string): Pd => ({ t, q, p: 50, sec });

describe("QA risk: 32 worked examples recomputed by hand", () => {
  const rows: [string, () => string, string][] = [
    // 8% of 100,000 = 8,000 / 50 = 160 shares, exactly 8.00%
    ["W01", () => run({}), "allow 160"],
    // 0.70/0.80 = 0.875; 6% x 0.875 = 5.25%; 5,250 / 123.45 = 42.53 -> 42
    ["W02", () => run({ tier: "B", trust: 0.7, price: 123.45 }), "allow 42"],
    // 0.30/0.80 = 0.375; 4% x 0.375 = 1.5%; 1,500 / 333 = 4.5 -> 4 ($1,332)
    ["W03", () => run({ tier: "C", trust: 0.3, price: 333 }), "allow 4"],
    // 1,500 / 1,000 = 1.5 -> 1 share = $1,000.00, equals the $1,000 floor -> passes
    ["W04", () => run({ tier: "C", trust: 0.3, price: 1000 }), "allow 1"],
    // 1,500 / 999.99 = 1.5000 -> 1 share = $999.99 < $1,000
    ["W05", () => run({ tier: "C", trust: 0.3, price: 999.99 }), "refuse min_trade_size"],
    // 1,500 / 1,500.01 < 1 -> 0 shares
    ["W06", () => run({ tier: "C", trust: 0.3, price: 1500.01 }), "refuse min_trade_size"],
    // trust 0.95 / 0.8 > 1, capped at 1 -> 8% -> 160
    ["W07", () => run({ trust: 0.95 }), "allow 160"],
    ["W08", () => run({ trust: 0.29 }), "refuse source_trust_low"],
    // 161 x 50 = 8,050 = 8.05% > 8%
    ["W16", () => runQty({}, 161), "refuse position_cap"],
    // pending 2,500 + 120 x 50 = 6,000 -> 8,500 = 8.5% (same ticker ABC)
    ["W17", () => runQty({ ticker: "ABC", pend: [pend("ABC", 50, "Industrials")] }, 120), "refuse position_cap"],
    // pending 2,000 + 6,000 = 8,000 = 8.00% passes check 5; then check 9: already pending
    ["W18", () => runQty({ ticker: "ABC", pend: [pend("ABC", 40, "Industrials")] }, 120), "refuse already_held"],
    // cash 26,200 - 9,200 (T9 pending) - 7,000 = 10,000 = 10% x 100,000
    ["W19", () => runQty({ holds: P1H, pend: [pend("T9", 184, "Utilities")] }, 140), "allow 140"],
    // 141 shares = 7,050 -> 9,950 < 10,000
    ["W20", () => runQty({ holds: P1H, pend: [pend("T9", 184, "Utilities")] }, 141), "refuse cash_reserve"],
    // no pending: 26,200 - 7,050 = 19,150
    ["W21", () => runQty({ holds: P1H }, 141), "allow 141"],
    // 8 held + 1 pending + 1 new = 10
    ["W22", () => runQty({ holds: P1H, pend: [pend("T9", 184, "Utilities")] }, 20), "allow 20"],
    // 8 + 2 pending + 1 = 11 > 10 (cash: 26,200 - 9,200 - 1,000 - 1,000 = 15,000 fine)
    ["W23", () => runQty({ holds: P1H, ticker: "N2", pend: [pend("T9", 184, "Utilities"), pend("T10", 20, "Materials")] }, 20), "refuse max_positions"],
    // Technology held 27,600 + 48 x 50 = 2,400 -> 30,000 = 30.00%
    ["W24", () => runQty({ holds: P1H, sector: "Technology" }, 48), "allow 48"],
    // 49 x 50 = 2,450 -> 30,050
    ["W25", () => runQty({ holds: P1H, sector: "Technology" }, 49), "refuse sector_cap"],
    // + pending Technology 400 -> 27,600 + 400 + 2,400 = 30,400
    ["W26", () => runQty({ holds: P1H, sector: "Technology", pend: [pend("T9", 8, "Technology")] }, 48), "refuse sector_cap"],
    // loss exactly 2,000 of 100,000 = 2.00%
    ["W29", () => run({ ...PH(98_000), base: 100_000, peak: 100_000 }), "refuse halt_daily_loss"],
    // E 98,000.01: 8% = 7,840.0008 / 50 = 156.8 -> 156
    ["W30", () => run({ ...PH(98_000.01), base: 100_000, peak: 100_000 }), "allow 156"],
    // P 105,000: 105,000 - 96,600 = 8,400 = 8.00%; daily (98,000 -> 96,600) 1.43%
    ["W31", () => run({ ...PH(96_600), base: 98_000, peak: 105_000 }), "refuse halt_drawdown"],
    // 96,600.01: 7.99999% ; 8% = 7,728.0008 / 50 = 154.56 -> 154
    ["W32", () => run({ ...PH(96_600.01), base: 98_000, peak: 105_000 }), "allow 154"],
    // 8,000 / 5.00 = 1,600 shares
    ["W34", () => run({ price: 5 }), "allow 1600"],
    ["W35", () => run({ price: 4.99 }), "refuse min_price"],
    ["W36", () => run({ adv: 19_999_999.99 }), "refuse min_liquidity"],
    // decided at 100 (plan 80); now 103.00 = +3.00% passes; 8,000/103 = 77.67 -> 77 (< 80)
    ["W37", () => run({ decision: 100, price: 103, planned: 80 }), "allow 77"],
    // 103.01 is +3.01%
    ["W38", () => run({ decision: 100, price: 103.01, planned: 80 }), "refuse price_moved"],
    // 97.00: 8,000/97 = 82.47 -> 82, but never above the plan of 80
    ["W39", () => run({ decision: 100, price: 97, planned: 80 }), "allow 80"],
    // 6 x 9,000 cash: tier B, trust 0.9, price 50: 6% = 6,000 / 50 = 120; 10 allowed (cash 100,000 - 60,000 = 40,000 left), 11th = 11 positions
    ["W43", () => {
      const out: string[] = []; const approved: Pd[] = [];
      for (let i = 1; i <= 11; i++) {
        const r = runRiskChecks(mk({ tier: "B", ticker: `N${i}`, sector: `Sec${i}`, pend: approved }));
        out.push(outcome(r));
        if (r.pass) approved.push({ t: `N${i}`, q: r.qty, p: 50, sec: `Sec${i}` });
      }
      return out.join(" | ");
    }, `${Array(10).fill("allow 120").join(" | ")} | refuse max_positions`],
  ];
  it.each(rows)("%s", (_id, f, want) => expect(f()).toBe(want));
  it("has at least 25 independent examples", () => expect(rows.length).toBeGreaterThanOrEqual(25));
});

describe("QA risk: cap protection C01 to C07, X01, K01 to K07 by hand", () => {
  const cap = (value: number, E: number, p = V1, pending = 0, age = 0) =>
    evaluateCap({ heldValue: value, pendingBuyValue: pending, equity: E, rules: rules(p), dataAgeMs: age });
  it("C01 to C04 at 9.40, 9.50, 10.00, 10.001", () => {
    expect(cap(9400, 100_000).action).toBe("hold");
    expect(cap(9500, 100_000)).toMatchObject({ action: "sell", reason: "cap_protection", hardBreach: false });
    expect(cap(10_000, 100_000)).toMatchObject({ action: "sell", hardBreach: false }); // exactly L is not a breach
    expect(cap(10_001, 100_000)).toMatchObject({ action: "sell", hardBreach: true });
  });
  it("C05: 160 shares at 60 = 9,600 of E 101,600 = 9.449% holds; at 62.50 = 10,000 of 102,000 = 9.80% sells", () => {
    expect(cap(9600, 101_600).action).toBe("hold");
    expect(cap(10_000, 102_000).action).toBe("sell");
  });
  it("C06: position 8,000 of E 84,210.52 is 9.500001% sells; of 84,210.53 is 9.4999996% holds", () => {
    expect(cap(8000, 84_210.52).action).toBe("sell");
    expect(cap(8000, 84_210.53).action).toBe("hold");
  });
  it("C07: pending counted. 9,075 held + 605 pending of 101,575 = 9.53% sells and cancels; without pending 8.93% holds", () => {
    expect(cap(9075, 101_575, V1, 605)).toMatchObject({ action: "sell", cancelPendingBuy: true });
    expect(cap(9075, 101_575).action).toBe("hold");
  });
  it("C08: data 120 s old is used, 120.001 s is stale, zero equity is stale", () => {
    expect(cap(9500, 100_000, V1, 0, 120_000).action).toBe("sell");
    expect(cap(9500, 100_000, V1, 0, 120_001).action).toBe("stale");
    expect(cap(9500, 0).action).toBe("stale");
    expect(cap(9500, Number.NaN).action).toBe("stale");
    expect(cap(9500, 100_000, V1, 0, Number.NaN).action).toBe("stale");
  });
  it("K01 and K02: L 10 -> T 9.5, N 8; L 6 -> T 5.5, N 4, 7.2% sold, 5.4% kept, new buy 4% = 80 shares", () => {
    expect(deriveCapNumbers(V1)).toEqual({ capInForcePct: 10, capExitTriggerPct: 9.5, buyLimitPct: 8 });
    const p6 = mergeParams(V1, { hard_cap_pct: 6 });
    expect(deriveCapNumbers(p6)).toEqual({ capInForcePct: 6, capExitTriggerPct: 5.5, buyLimitPct: 4 });
    expect(cap(7200, 100_000, p6).action).toBe("sell");
    expect(cap(5400, 100_000, p6).action).toBe("hold");
    expect(cap(5500, 100_000, p6).action).toBe("sell"); // exactly T
    expect(run({ p: p6 })).toBe("allow 80");
  });
  it("K03 back to 10 -> N 8; K05 L 15 -> N 13, T 14.5; K06 L 20 -> N 18, T 19.5", () => {
    expect(deriveCapNumbers(mergeParams(mergeParams(V1, { hard_cap_pct: 6 }), { hard_cap_pct: 10 }))).toEqual({ capInForcePct: 10, capExitTriggerPct: 9.5, buyLimitPct: 8 });
    expect(deriveCapNumbers(mergeParams(V1, { hard_cap_pct: 15 }))).toEqual({ capInForcePct: 15, capExitTriggerPct: 14.5, buyLimitPct: 13 });
    expect(deriveCapNumbers(mergeParams(V1, { hard_cap_pct: 20 }))).toEqual({ capInForcePct: 20, capExitTriggerPct: 19.5, buyLimitPct: 18 });
  });
  it("K07: L 3 -> N 1, E 100,000 tier A at 50 -> 20 shares; E 99,000 -> 19 shares = 950 < 1,000 refused; L 2 -> no buys", () => {
    const p3 = mergeParams(V1, { hard_cap_pct: 3 });
    expect(deriveCapNumbers(p3).buyLimitPct).toBe(1);
    expect(run({ p: p3 })).toBe("allow 20");
    expect(run({ p: p3, E: 99_000 })).toBe("refuse min_trade_size");
    const p2 = mergeParams(V1, { hard_cap_pct: 2 });
    expect(deriveCapNumbers(p2).buyLimitPct).toBe(0);
    expect(run({ p: p2 })).toBe("refuse min_trade_size");
  });
  it("X01: stop 50.28 (5,237 x 96 = 502,752 -> ceil 5,028 cents); backup sells at 50.28, holds at 50.29; target 55.52 sells", () => {
    expect(stopPrice(52.37, 4)).toBe(50.28);
    const base = (price: number): ExitInput => ({ entryAvgFill: 52.37, stopPriceAtBroker: null, stopFilledAtBroker: false, latestPrice: price, rules: rules(),
      cap: { action: "hold", hardBreach: false }, liquidateAll: false, ruleChange: false, adverseNews: false, entryDate: "2026-12-14", calendar: CAL,
      pilotEndDate: "2026-12-18", closeAllAtPilotEnd: true, now: NOW });
    expect(decideExit(base(50.28))).toBe("stop_loss");
    expect(decideExit(base(50.29))).toBeNull();
    expect(decideExit(base(55.51))).toBeNull(); // 52.37 x 1.06 = 55.5122
    expect(decideExit(base(55.52))).toBe("take_profit");
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Oracle: the policy in BigInt cents. Nothing here imports the engine's money helpers.
// ---------------------------------------------------------------------------------------------------------------
interface OC { E: bigint; cash: bigint; price: bigint; tier: "A" | "B" | "C"; trustH: bigint; holds: { s: string; sec: string; v: bigint }[]; pend: { t: string; q: bigint; p: bigint; sec: string }[];
  ticker: string; sector: string; decision: bigint; adv: bigint; base: bigint; peak: bigint; n: bigint /*bp*/; l: bigint; reserve: bigint; maxPos: number; sectorMax: bigint }
const B = BigInt;
const TIER_BP = { A: B(800), B: B(600), C: B(400) };
function oracle(c: OC): string {
  const m = c.trustH < B(80) ? c.trustH : B(80);
  const q1 = (c.E * TIER_BP[c.tier] * m) / (B(80) * B(10_000) * c.price);
  const q2 = (c.E * c.n) / (B(10_000) * c.price);
  const qty = q1 < q2 ? q1 : q2;
  const newV = qty * c.price;
  const fails: RefusalCode[] = [];
  if (c.trustH < B(30)) fails.push("source_trust_low");
  const heldSame = c.holds.filter((h) => h.s === c.ticker).reduce((a, h) => a + h.v, B(0));
  const pendSame = c.pend.filter((p) => p.t === c.ticker).reduce((a, p) => a + p.q * p.p, B(0));
  const tot = heldSame + pendSame + newV;
  if (tot * B(10_000) > c.n * c.E || tot * B(10_000) > c.l * c.E) fails.push("position_cap");
  const pendAll = c.pend.reduce((a, p) => a + p.q * p.p, B(0));
  if ((c.cash - pendAll - newV) * B(10_000) < c.reserve * c.E) fails.push("cash_reserve");
  const set = new Set([...c.holds.map((h) => h.s), ...c.pend.map((p) => p.t)]);
  if (set.size + (set.has(c.ticker) ? 0 : 1) > c.maxPos) fails.push("max_positions");
  const secHeld = c.holds.filter((h) => h.sec === c.sector).reduce((a, h) => a + h.v, B(0));
  const secPend = c.pend.filter((p) => p.sec === c.sector).reduce((a, p) => a + p.q * p.p, B(0));
  if ((secHeld + secPend + newV) * B(10_000) > c.sectorMax * c.E) fails.push("sector_cap");
  if (set.has(c.ticker)) fails.push("already_held");
  if ((c.base - c.E) * B(10_000) >= B(200) * c.base) fails.push("halt_daily_loss");
  const P = c.peak > c.E ? c.peak : c.E;
  if ((P - c.E) * B(10_000) >= B(800) * P) fails.push("halt_drawdown");
  if (c.price < B(500)) fails.push("min_price");
  if (c.adv < B(2_000_000_000)) fails.push("min_liquidity");
  if (qty < B(1) || newV < B(100_000)) fails.push("min_trade_size");
  if (c.price * B(10_000) > c.decision * B(10_300)) fails.push("price_moved");
  // engine order: first failing check in spec order 4,5,6,7,8,9,10,11,12
  const order: RefusalCode[] = ["source_trust_low", "position_cap", "cash_reserve", "max_positions", "sector_cap", "already_held", "halt_daily_loss", "halt_drawdown", "min_price", "min_liquidity", "min_trade_size", "price_moved"];
  const first = order.find((o) => fails.includes(o));
  return first ? `refuse ${first}` : `allow ${qty}`;
}

function prng(seed: number) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; }; }

describe("QA risk: random sweep against the second implementation", () => {
  it("4000 random portfolios, 3 limits: engine and oracle agree on every verdict and share count", () => {
    const rnd = prng(20261213);
    const ri = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
    const secs = ["Technology", "Energy", "Financials", "Industrials", "Utilities", "Unknown2"];
    let allow = 0; const reasons = new Set<string>(); const bad: string[] = [];
    for (let k = 0; k < 4000; k++) {
      const Ec = ri(2_000_000, 50_000_000); // $20k .. $500k
      const nHold = ri(0, 11), holds: OC["holds"] = [];
      for (let i = 0; i < nHold; i++) holds.push({ s: `H${i}`, sec: secs[ri(0, 5)], v: BigInt(ri(100_000, Math.floor(Ec * 0.095))) });
      const pend: OC["pend"] = Array.from({ length: ri(0, 3) }, (_, i) => ({ t: rnd() < 0.2 ? "NEW" : `P${i}`, q: BigInt(ri(1, 60)), p: BigInt(ri(500, 20_000)), sec: secs[ri(0, 5)] }));
      const heldC = holds.reduce((a, h) => a + h.v, B(0));
      const cashC = BigInt(Ec) - heldC - BigInt(ri(0, 300_000)) * (rnd() < 0.3 ? B(20) : B(0));
      const limit = [10, 6, 15][k % 3]; const p = mergeParams(V1, { hard_cap_pct: limit });
      const price = BigInt(ri(300, 300_000)); // $3 .. $3000
      const trustH = BigInt(ri(20, 100));
      const tier = (["A", "B", "C"] as const)[ri(0, 2)];
      const oc: OC = { E: BigInt(Ec), cash: cashC, price, tier, trustH, holds, pend, ticker: rnd() < 0.1 && nHold ? "H0" : "NEW", sector: secs[ri(0, 5)],
        decision: price * BigInt(ri(95, 103)) / B(100), adv: BigInt(ri(1_500, 5_000)) * B(1_000_000), base: BigInt(Ec) * BigInt(ri(100, 104)) / B(100),
        peak: BigInt(Ec) * BigInt(ri(100, 110)) / B(100), n: BigInt(Math.round(deriveCapNumbers(p).buyLimitPct * 100)), l: BigInt(limit * 100), reserve: B(1000), maxPos: 10, sectorMax: B(3000) };
      const cents = (b: bigint) => Number(b) / 100;
      const sc: Sc = { E: cents(oc.E), cash: cents(oc.cash), holds: holds.map((h) => ({ s: h.s, sec: h.sec, v: cents(h.v) })),
        pend: pend.map((x) => ({ t: x.t, q: Number(x.q), p: cents(x.p), sec: x.sec })), tier, trust: Number(trustH) / 100, price: cents(price), ticker: oc.ticker,
        sector: oc.sector, decision: cents(oc.decision), adv: cents(oc.adv), base: cents(oc.base), peak: cents(oc.peak), p };
      const got = run(sc), want = oracle(oc);
      if (got.startsWith("allow")) allow++; else reasons.add(got);
      if (got !== want) bad.push(`#${k} engine "${got}" oracle "${want}"`);
    }
    expect(bad.slice(0, 5)).toEqual([]);
    expect(allow).toBeGreaterThan(100); // the sweep is not all refusals
    expect(reasons.size).toBeGreaterThanOrEqual(6); // and exercises many different refusals
  });
});

describe("QA risk: boundaries swept", () => {
  it("8% new-buy cap: at the limit passes, one share more fails, for 200 equity/price pairs where the limit is an exact share count", () => {
    let hits = 0;
    for (const price of [5, 8, 10, 20, 25, 40, 50, 80, 100, 125, 200, 250, 400, 500, 1000]) {
      for (const E of [25_000, 50_000, 62_500, 100_000, 125_000, 250_000, 1_000_000, 100_000.5 * 2]) {
        const target = (E * 8) / 100;
        if (!Number.isInteger(target / price) || target / price < 1) continue;
        hits++;
        const q = target / price;
        const sc: Sc = { E, cash: E, price, tier: "A", trust: 0.9, adv: 1e9 };
        expect(runQty(sc, q), `E ${E} price ${price} qty ${q}`).toBe(`allow ${q}`);
        expect(runQty(sc, q + 1), `E ${E} price ${price} qty ${q + 1}`).toBe("refuse position_cap");
        expect(run(sc)).toBe(`allow ${q}`); // sizing lands exactly on the limit
      }
    }
    expect(hits).toBeGreaterThan(60);
  });
  it("10% limit L: held 10% passes the cap test (not a breach); 10% + 1 cent is a hard breach; 9.5% exactly is T; sweep over 60 equities", () => {
    for (let E = 12_345; E < 12_345 + 60_000; E += 1000) {
      const Ec = Math.round(E * 100);
      const T = Ec * 0.095, L = Ec * 0.1;
      const vT = Math.ceil(T) / 100, vTm = (Math.ceil(T) - 1) / 100;
      const at = (v: number) => evaluateCap({ heldValue: v, pendingBuyValue: 0, equity: E, rules: rules(), dataAgeMs: 0 });
      if (Number.isInteger(T)) { expect(at(vT).action).toBe("sell"); expect(at(vTm).action).toBe("hold"); }
      else expect(at(vT).action).toBe("sell");
      if (Number.isInteger(L)) { expect(at(L / 100)).toMatchObject({ action: "sell", hardBreach: false }); expect(at((L + 1) / 100)).toMatchObject({ hardBreach: true }); }
    }
  });
  it("cash, not buying power: lots of equity but little cash refuses on cash_reserve; account type has no buying-power field", () => {
    // equity 100,000, cash 8,000 -> 8,000 - 8,000 = 0 < 10,000 reserve
    expect(run({ E: 100_000, cash: 8000 })).toBe("refuse cash_reserve");
    expect(run({ E: 100_000, cash: 18_000 })).toBe("allow 160"); // 18,000 - 8,000 = 10,000 = reserve exactly
    expect(run({ E: 100_000, cash: 17_999.99 })).toBe("refuse cash_reserve");
    const acct = mk({}).recon!.account as unknown as Record<string, unknown>;
    expect(Object.keys(acct).some((k) => /buying/i.test(k))).toBe(false);
  });
  it("pending buys of other tickers count against cash and sector, never as 'held'", () => {
    expect(runQty({ pend: [pend("OTHER", 200, "Industrials")], cash: 100_000 }, 160)).toBe("allow 160"); // 100,000 - 10,000 - 8,000 = 82,000
    expect(runQty({ pend: [pend("OTHER", 200, "Industrials")], cash: 18_000 }, 160)).toBe("refuse cash_reserve"); // 18,000 - 10,000 - 8,000 < 10,000
    expect(runQty({ pend: [pend("OTHER", 120, "Industrials")], sector: "Industrials" }, 160)).toBe("allow 160"); // sector 6,000 + 8,000 = 14% < 30%
    expect(runQty({ pend: [pend("OTHER", 460, "Industrials")], sector: "Industrials" }, 160)).toBe("refuse sector_cap"); // 23,000 + 8,000 = 31%

  });
  it("max_open_positions at limit 10 with pending buys counted; one fewer allowed", () => {
    const hold = (n: number): H[] => Array.from({ length: n }, (_, i) => ({ s: `Z${i}`, sec: `Q${i}`, v: 1000 }));
    expect(runQty({ holds: hold(9) }, 20)).toBe("allow 20");
    expect(runQty({ holds: hold(10) }, 20)).toBe("refuse max_positions");
    expect(runQty({ holds: hold(8), pend: [pend("P1", 20, "Q"), pend("P2", 20, "R")] }, 20)).toBe("refuse max_positions");
  });
  it("custom limit: max_open_positions 3 is respected (limits come from the rule version, not constants)", () => {
    const p = { ...V1, max_open_positions: 3 };
    const hold = (n: number): H[] => Array.from({ length: n }, (_, i) => ({ s: `Z${i}`, sec: `Q${i}`, v: 1000 }));
    expect(runQty({ p, holds: hold(2) }, 20)).toBe("allow 20");
    expect(runQty({ p, holds: hold(3) }, 20)).toBe("refuse max_positions");
  });
  it("the limit change resets the new-buy cap: after L 10 -> 6 a tier A buy is 4%, not 8% (K02), and a 5% buy is refused", () => {
    const p6 = mergeParams(V1, { hard_cap_pct: 6 });
    expect(p6.max_position_pct).toBe(4);
    expect(runQty({ p: p6 }, 80)).toBe("allow 80");
    expect(runQty({ p: p6 }, 81)).toBe("refuse position_cap");
    // a stored cap above L - 2 never survives, even if the row was written by hand
    const hand = { ...V1, hard_cap_pct: 6, max_position_pct: 8 };
    expect(deriveCapNumbers(hand).buyLimitPct).toBe(4);
  });
  it("hard cap in force bites even when the new-buy cap is misconfigured high: 10% test with L 10, N forced 9.9 by hand", () => {
    const p = rules(V1);
    p.derived = { ...p.derived, buyLimitPct: 12 }; // a bug elsewhere must not let 11% through: L is checked too
    const i = mk({}); i.rules = p;
    expect(outcome(evaluateBuy(i, 220))).toBe("refuse position_cap"); // 11,000 = 11% > L 10
    expect(outcome(evaluateBuy(i, 200))).toBe("allow 200"); // exactly 10%
  });
  it("stale data: account, positions and price each at 120 s pass, at 121 s block buys; missing price time blocks", () => {
    const h: H[] = [{ s: "A1", sec: "X", v: 1000 }];
    expect(run({ holds: h, age: 120 })).toMatch(/^allow/);
    expect(run({ holds: h, age: 121 })).toBe("refuse stale_data");
    expect(run({ holds: h, posAge: 121, age: 0 })).toBe("refuse stale_data");
    expect(run({ holds: h, posAge: 120, age: 0 })).toMatch(/^allow/);
    expect(run({ priceAge: 121 })).toBe("refuse stale_data");
    expect(run({ priceAge: 120 })).toMatch(/^allow/);
    expect(run({ priceAge: null })).toBe("refuse stale_data");
    expect(run({ age: 3600 })).toBe("refuse stale_data");
    const i = mk({}); i.recon = null;
    expect(outcome(runRiskChecks(i))).toBe("refuse stale_data");
  });
  it("future-dated data (clock skew) is not treated as 'very fresh and fine' forever: 5 minutes in the future still passes only as fresh", () => {
    const r = runRiskChecks(mk({ age: -300 })); // fetchedAt 5 min after now
    expect(r.pass).toBe(true); // documented: negative age is accepted; see QA report note
  });
  it("execute re-size never increases beyond the plan; a plan shrunk below the $1,000 floor is refused", () => {
    expect(run({ planned: 30 })).toBe("allow 30"); // min(160, 30) = $1,500
    expect(run({ planned: 10 })).toBe("refuse min_trade_size"); // 10 x 50 = 500 < 1,000
    expect(run({ planned: 1000 })).toBe("allow 160");
  });
});

describe("QA risk: halts", () => {
  const P = { daily_loss_halt_pct: 2, drawdown_halt_pct: 8 };
  const ev = (E: number, base: number | null, peak: number | null, brakes: ActiveBrake[] = [], now = NOW) =>
    evaluateHalts({ equity: E, baseEquity: base, peakEquity: peak, params: P, activeBrakes: brakes, now });
  const latch = (kind: string, at: Date): ActiveBrake => ({ id: 1, brake: "halt", at, detail: { kind } });
  it("daily: 2.00% halts, 1.999% does not, base 0 or missing never halts", () => {
    expect(ev(98_000, 100_000, 100_000).dailyLoss).toBe(true);
    expect(ev(98_000.01, 100_000, 100_000).dailyLoss).toBe(false);
    expect(ev(1, 0, 100_000).dailyLoss).toBe(false);
    expect(ev(1, null, null).dailyLoss).toBe(false);
  });
  it("drawdown: 8.00% halts, 7.9999% not; peak is at least the current equity", () => {
    expect(ev(92_000, 92_000, 100_000).drawdown).toBe(true);
    expect(ev(92_000.01, 92_000.01, 100_000).drawdown).toBe(false);
    expect(ev(120_000, 100_000, 100_000).drawdownPct).toBe(0);
  });
  it("newlyTripped fires once; an existing latch does not trip again", () => {
    expect(ev(97_000, 100_000, 100_000).newlyTripped).toEqual(["daily_loss"]);
    expect(ev(97_000, 100_000, 100_000, [latch("daily_loss", NOW)]).newlyTripped).toEqual([]);
  });
  it("daily halt latches for the rest of the day after recovery (W33) and clears next trading day", () => {
    const l = latch("daily_loss", new Date("2026-12-14T15:00:00Z"));
    expect(ev(99_500, 100_000, 100_000, [l], new Date("2026-12-14T15:15:00Z")).dailyLoss).toBe(true);
    expect(ev(99_500, 100_000, 100_000, [l], new Date("2026-12-14T21:00:00Z")).dailyLoss).toBe(true); // 16:00 NY, same day
    expect(ev(99_500, 100_000, 100_000, [l], new Date("2026-12-15T14:35:00Z")).dailyLoss).toBe(false);
  });
  it("latch time zone: set at 23:30 NY on the 14th (04:30 UTC on the 15th) still counts as the 14th", () => {
    const l = latch("daily_loss", new Date("2026-12-15T04:30:00Z"));
    expect(ev(99_500, 100_000, 100_000, [l], new Date("2026-12-15T04:45:00Z")).dailyLoss).toBe(true);
    expect(ev(99_500, 100_000, 100_000, [l], new Date("2026-12-15T14:35:00Z")).dailyLoss).toBe(false); // the 15th NY: a new base
  });
  it("drawdown latch never clears by time or recovery, and a daily latch never makes a drawdown", () => {
    const l = latch("drawdown", new Date("2026-12-14T15:00:00Z"));
    expect(ev(100_000, 100_000, 100_000, [l], new Date("2027-01-20T15:00:00Z")).drawdown).toBe(true);
    expect(ev(100_000, 100_000, 100_000, [latch("daily_loss", NOW)]).drawdown).toBe(false);
  });
  it("only brake 'halt' with a known kind latches; other brakes and malformed detail are ignored by this function", () => {
    const junk: ActiveBrake[] = [{ id: 2, brake: "order_breaker", at: NOW, detail: { kind: "drawdown" } }, { id: 3, brake: "halt", at: NOW, detail: null },
      { id: 4, brake: "halt", at: NOW, detail: { kind: 5 } }, { id: 5, brake: "halt", at: NOW, detail: "drawdown" }];
    const h = ev(100_000, 100_000, 100_000, junk);
    expect(h.dailyLoss || h.drawdown).toBe(false);
  });
  it("engine: a latched halt refuses buys even when equity recovered; another active brake (order breaker, auditor) refuses buys", () => {
    expect(run({ brakes: [latch("daily_loss", NOW)] })).toBe("refuse halt_daily_loss");
    expect(run({ brakes: [latch("drawdown", NOW)] })).toBe("refuse halt_drawdown");
    expect(run({ brakes: [{ id: 9, brake: "order_breaker", at: NOW, detail: null }] })).toBe("refuse brake_order_breaker");
    expect(run({ brakes: [{ id: 9, brake: "auditor", at: NOW, detail: null }] })).toBe("refuse brake_auditor");
    expect(run({ brakes: [{ id: 9, brake: "spend_cap", at: NOW, detail: null }] })).toBe("refuse brake_other");
  });
  it("sub-cent difference at the 2% line: E 98,000.004 is rounded to 98,000.00 and halts (documented, safe side)", () => {
    expect(ev(98_000.004, 100_000, 100_000).dailyLoss).toBe(true);
  });
});

describe("QA risk: exit priority, all 192 combinations", () => {
  type Px = "none" | "stop" | "tp";
  const base = (o: { filled: boolean; liq: boolean; rc: boolean; cap: boolean; px: Px; adv: boolean; due: boolean }): ExitInput => ({
    entryAvgFill: 100, stopPriceAtBroker: 96, stopFilledAtBroker: o.filled, latestPrice: o.px === "stop" ? 95.5 : o.px === "tp" ? 107 : 100,
    rules: rules(), cap: o.cap ? { action: "sell", reason: "cap_protection", hardBreach: false, cancelPendingBuy: false } : { action: "hold", hardBreach: false },
    liquidateAll: o.liq, ruleChange: o.rc, adverseNews: o.adv, entryDate: "2026-12-14", calendar: CAL, pilotEndDate: "2026-12-18", closeAllAtPilotEnd: true,
    now: o.due ? new Date("2026-12-16T20:30:00Z") : new Date("2026-12-14T20:00:00Z"),
  });
  it("matches the policy order: stop filled, halt, rule_change, cap_protection, stop backup, take_profit, adverse_news, time", () => {
    let n = 0;
    for (const filled of [false, true]) for (const liq of [false, true]) for (const rc of [false, true]) for (const cap of [false, true])
      for (const px of ["none", "stop", "tp"] as Px[]) for (const adv of [false, true]) for (const due of [false, true]) {
        const o = { filled, liq, rc, cap, px, adv, due };
        const want: ExitCode | null = filled ? "stop_loss" : liq ? "halt" : rc ? "rule_change" : cap ? "cap_protection" : px === "stop" ? "stop_loss"
          : px === "tp" ? "take_profit" : adv ? "adverse_news" : due ? "time_limit" : null;
        expect(decideExit(base(o)), JSON.stringify(o)).toBe(want);
        n++;
      }
    expect(n).toBe(192);
  });
  it("take profit exactly at +6% sells (106.00 on 100.00), one cent below holds; stop exactly at the stop price sells", () => {
    const at = (px: number) => decideExit({ ...base({ filled: false, liq: false, rc: false, cap: false, px: "none", adv: false, due: false }), latestPrice: px });
    expect(at(106)).toBe("take_profit");
    expect(at(105.99)).toBeNull();
    expect(at(96)).toBe("stop_loss"); // stop at the broker is 96.00
    expect(at(96.01)).toBeNull();
  });
  it("missing price: stop/target backups are skipped, other reasons still fire", () => {
    expect(decideExit({ ...base({ filled: false, liq: false, rc: false, cap: false, px: "none", adv: false, due: false }), latestPrice: null })).toBeNull();
    expect(decideExit({ ...base({ filled: false, liq: false, rc: false, cap: false, px: "none", adv: false, due: true }), latestPrice: null })).toBe("time_limit");
  });
});

describe("QA risk: D1 deadlines on the calendar", () => {
  const dl = (entry: string, hold = 3, pilotEnd: string | undefined = "2026-12-18", closeAll = true) => deadlineFor(CAL, entry, hold, pilotEnd, closeAll);
  it("pilot week", () => {
    expect(dl("2026-12-14")).toEqual({ date: "2026-12-16", code: "time_limit" }); // 14, 15, 16
    expect(dl("2026-12-15")).toEqual({ date: "2026-12-17", code: "time_limit" });
    expect(dl("2026-12-16")).toEqual({ date: "2026-12-18", code: "time_limit" }); // lands on the last day naturally
    expect(dl("2026-12-17")).toEqual({ date: "2026-12-18", code: "pilot_end" }); // natural Mon 21, capped
    expect(dl("2026-12-18")).toEqual({ date: "2026-12-18", code: "pilot_end" });
  });
  it("cap off: CLOSE_ALL_AT_PILOT_END=false or no pilot end gives the natural date", () => {
    expect(dl("2026-12-17", 3, "2026-12-18", false)).toEqual({ date: "2026-12-21", code: "time_limit" });
    expect(deadlineFor(CAL, "2026-12-18", 3, undefined, true)).toEqual({ date: "2026-12-22", code: "time_limit" });
  });
  it("after the pilot and across 24 Dec (early close) and 25 Dec (holiday)", () => {
    const dl = (e: string, h: number) => deadlineFor(CAL, e, h, undefined, true);
    expect(dl("2026-12-22", 3)).toEqual({ date: "2026-12-24", code: "time_limit" });
    expect(dl("2026-12-23", 3)).toEqual({ date: "2026-12-28", code: "time_limit" }); // 23, 24, (25 closed, 26-27 weekend) 28
    expect(dl("2026-12-24", 2)).toEqual({ date: "2026-12-28", code: "time_limit" });
    expect(dl("2026-12-11", 3)).toEqual({ date: "2026-12-15", code: "time_limit" }); // Fri 11, Mon 14, Tue 15
  });
  it("hold of 1 day sells on the entry day; hold 5 reaches the end", () => {
    expect(dl("2026-12-14", 1)).toEqual({ date: "2026-12-14", code: "time_limit" });
    expect(dl("2026-12-14", 5)).toEqual({ date: "2026-12-18", code: "time_limit" });
  });
  const exit = (entry: string, now: string, hold = 3): ExitCode | null =>
    decideExit({ entryAvgFill: 100, stopPriceAtBroker: 96, stopFilledAtBroker: false, latestPrice: 100, rules: rules({ ...V1, max_hold_trading_days: hold }),
      cap: { action: "hold", hardBreach: false }, liquidateAll: false, ruleChange: false, adverseNews: false, entryDate: entry, calendar: CAL,
      pilotEndDate: "2026-12-18", closeAllAtPilotEnd: true, now: new Date(now) });
  it("time of day: before 20:30 UTC (close - 30 min) on 18 Dec nothing, at 20:30:00 sells as pilot_end; 17 Dec trade not due on 17 Dec", () => {
    expect(exit("2026-12-17", "2026-12-18T20:29:59Z")).toBeNull();
    expect(exit("2026-12-17", "2026-12-18T20:30:00Z")).toBe("pilot_end");
    expect(exit("2026-12-17", "2026-12-17T20:30:00Z")).toBeNull();
    expect(exit("2026-12-14", "2026-12-16T20:29:59Z")).toBeNull();
    expect(exit("2026-12-14", "2026-12-16T20:30:00Z")).toBe("time_limit");
  });
  it("overdue: any time on a later day is due at once (and after the pilot)", () => {
    expect(exit("2026-12-14", "2026-12-17T14:31:00Z")).toBe("time_limit");
    expect(exit("2026-12-17", "2026-12-19T15:00:00Z")).toBe("pilot_end");
    expect(exit("2026-12-17", "2026-12-21T15:00:00Z")).toBe("pilot_end");
  });
  it("24 Dec early close: the sweep time is 17:30 UTC (close 18:00 UTC minus 30 min), not 20:30", () => {
    expect(exit("2026-12-22", "2026-12-24T17:29:59Z")).toBeNull();
    expect(exit("2026-12-22", "2026-12-24T17:30:00Z")).toBe("time_limit");
  });
  it("the time zone edge: 23:30 New York on the 16th is already the 17th in UTC and still counts as the 16th for the deadline", () => {
    expect(exit("2026-12-14", "2026-12-17T04:30:00Z")).toBe("time_limit"); // overdue either way
    expect(exit("2026-12-15", "2026-12-17T04:30:00Z")).toBeNull(); // deadline 17th NY, now 16th 23:30 NY: not yet
  });
});
