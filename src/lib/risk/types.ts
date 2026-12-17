// Risk engine types (ARCHITECTURE 13.4, docs/TRADING_POLICY.md). Additions to the freeze are marked ADDED.
import type { ReconcileResult } from "@/lib/broker/reconcile";
import type { ActiveRules } from "@/lib/rules/types";

export type RiskCheckId =
  | "R01_paper" | "R02_market_open" | "R03_trading_on" | "R04_news_link" | "R05_position_cap"
  | "R06_cash_reserve" | "R07_open_positions" | "R08_sector_cap" | "R09_ticker_allowed"
  | "R10_halts" | "R11_floors" | "R12_price_near_decision" | "R13_custom_instructions";

/** Rule codes saved in risk_events.rule_id (policy section 2). */
export type RefusalCode =
  | "stale_data" | "paper_account" | "market_closed" | "outside_buy_window" | "trading_disabled" | "brakes_missing"
  | "entries_paused" | "link_unverified" | "source_trust_low" | "position_cap" | "cash_reserve" | "max_positions"
  | "sector_cap" | "ticker_blocked" | "sector_blocked" | "already_held" | "instrument_not_allowed"
  | "halt_daily_loss" | "halt_drawdown" | "brake_order_breaker" | "brake_auditor" | "brake_other"
  | "min_price" | "min_liquidity" | "min_trade_size" | "price_moved" | "custom_instruction" | "compliance_unavailable";

export type BrakeName = "order_breaker" | "spend_cap" | "halt" | "auditor" | "other";
export interface ActiveBrake { id: number; brake: BrakeName; at: Date; detail: unknown }

export interface Proposal {
  tradeCode: string; ticker: string; tier: "A" | "B" | "C"; quantScore: number; primaryEventId: number;
  newsUrl: string; linkVerified: boolean; decisionPrice: number; trustUsed: number;
  compliance: "allowed" | "blocked" | "not_needed" | "unavailable"; // ADDED "unavailable": Prompt C failed (7.4)
}

export interface RiskInput {
  proposal: Proposal;
  rules: ActiveRules;
  recon: Extract<ReconcileResult, { status: "fresh" }> | null;
  market: {
    isOpen: boolean; minutesToOpen: number; // negative = minutes since the open
    latestPrice: number | null; priceAt: Date | null; avgDollarVolumeUsd: number | null; sector: string | null;
    buyWindowEndMin?: number; // minutes after the open when new buys stop; default 120 (R02). Later for in-session rounds.
    tradingDayActive: boolean; // ADDED: decide: today is a trading day and now is before its close
    instrument: { assetClass: string; tradable: boolean; isEtf: boolean; exchange: string } | null; // ADDED (check 9, D4)
  };
  switches: { paper: boolean; tradingEnabled: boolean; dryRun: boolean; brakesOk: boolean };
  pendingBuys: { ticker: string; qty: number; price: number; sector: string | null }[];
  openTradeTickers: string[]; sectorOfHeld: Record<string, string | null>;
  blockedTickers: string[];
  activeBrakes: ActiveBrake[];
  now: Date;
  phase: "decide" | "execute"; // ADDED: check 2 differs
  equityRef: { baseEquity: number | null; peakEquity: number | null }; // ADDED: halts need base B and peak P (policy 4)
  plannedQty?: number; // ADDED: execute re-sizes and never increases (policy 2, point 4)
}

export interface CheckResult { id: RiskCheckId; pass: boolean; detail: string; code?: RefusalCode }
declare const riskBrand: unique symbol;
export type RiskPass = {
  pass: true; qty: number; dollars: number; dataFreshAt: Date; checkedAt: Date; results: CheckResult[];
  readonly [riskBrand]: true; // only engine.ts builds one; the gate re-checks dataFreshAt
};
export type RiskFail = { pass: false; failed: RiskCheckId; code: RefusalCode; results: CheckResult[] };
