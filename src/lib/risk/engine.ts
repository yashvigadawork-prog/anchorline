// The 13 risk checks of spec 8.3 in order (docs/TRADING_POLICY.md section 2). Pure, synchronous, no I/O.
// Exits never come through here. All 13 always run; the first failure is named, the others stay in `results`.
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { risk_events } from "@/lib/db/schema";
import type * as schema from "@/lib/db/schema";
import { atMost, bp, cents, MAX_DATA_AGE_MS, MAX_FUTURE_SKEW_MS } from "./money";
import { evaluateHalts } from "./halts";
import { sizeQty } from "./sizing";
import type { CheckResult, RefusalCode, RiskCheckId, RiskFail, RiskInput, RiskPass } from "./types";

const PAPER_OK = (s: RiskInput["switches"]) => s.paper;
const UNKNOWN = "Unknown";
const valueC = (qty: number, price: number) => Math.round(qty * price * 100);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

type Ctx = ReturnType<typeof context>;

function context(i: RiskInput, qty: number) {
  const { recon, market, now, rules } = i;
  const price = market.latestPrice;
  const equityC = recon ? cents(recon.account.equity) : 0;
  const cashC = recon ? cents(recon.account.cash) : 0;
  const times = [
    ...(recon ? [recon.account.fetchedAt, ...recon.positions.map((p) => p.fetchedAt)] : []),
    ...(market.priceAt ? [market.priceAt] : []),
  ];
  const oldest = times.length ? new Date(Math.min(...times.map((t) => t.getTime()))) : null;
  const stale = !recon || price === null || price <= 0 || market.priceAt === null
    || now.getTime() - (oldest as Date).getTime() > MAX_DATA_AGE_MS
    || (oldest as Date).getTime() - now.getTime() > MAX_FUTURE_SKEW_MS;
  const positions = recon?.positions ?? [];
  const sector = market.sector ?? UNKNOWN;
  const secOf = (s: string | null | undefined) => s ?? UNKNOWN;
  return {
    i, qty, price: price ?? 0, equityC, cashC, stale, oldest, sector, rules, positions,
    newC: valueC(qty, price ?? 0), secOf,
    pendC: sum(i.pendingBuys.map((p) => valueC(p.qty, p.price))),
  };
}

const ok = (id: RiskCheckId, detail: string): CheckResult => ({ id, pass: true, detail });
const no = (id: RiskCheckId, code: RefusalCode, detail: string): CheckResult => ({ id, pass: false, code, detail });
const usd = (c: number) => (c / 100).toFixed(2);

const checks: ((c: Ctx) => CheckResult)[] = [
  // 1 paper account (a missing or stale read counts as stale_data)
  (c) => {
    const a = c.i.recon?.account;
    if (!a) return no("R01_paper", "stale_data", "no fresh account read");
    if (!PAPER_OK(c.i.switches)) return no("R01_paper", "paper_account", "broker is not the paper endpoint");
    if (a.status !== "ACTIVE" || a.tradingBlocked || a.accountBlocked) {
      return no("R01_paper", "paper_account", `account status ${a.status}, trading_blocked ${a.tradingBlocked}, account_blocked ${a.accountBlocked}`);
    }
    return ok("R01_paper", "paper, ACTIVE, not blocked");
  },
  // 2 market
  (c) => {
    const { market: m, phase } = c.i;
    if (phase === "decide") {
      return m.tradingDayActive ? ok("R02_market_open", "trading day, before close") : no("R02_market_open", "market_closed", "not a trading day or after the close");
    }
    if (!m.isOpen) return no("R02_market_open", "market_closed", "market is closed");
    const since = -m.minutesToOpen;
    const end = m.buyWindowEndMin ?? 120;
    return since >= 5 && since <= end ? ok("R02_market_open", `${since.toFixed(2)} min after the open`)
      : no("R02_market_open", "outside_buy_window", `${since.toFixed(2)} min after the open; window is 5 to ${end}`);
  },
  // 3 switches (DRY_RUN passes: the plan is built and the gate stops the order)
  (c) => {
    const s = c.i.switches;
    if (!s.tradingEnabled) return no("R03_trading_on", "trading_disabled", "TRADING_ENABLED is not true");
    if (!s.brakesOk) return no("R03_trading_on", "brakes_missing", "a brake value is missing or invalid");
    if (c.rules.params.new_entries_paused) return no("R03_trading_on", "entries_paused", "new entries are paused");
    return ok("R03_trading_on", `dry_run ${s.dryRun}`);
  },
  // 4 news and link
  (c) => {
    const p = c.i.proposal;
    if (!p.linkVerified) return no("R04_news_link", "link_unverified", "primary link not verified this cycle");
    return p.trustUsed >= 0.3 ? ok("R04_news_link", `trust ${p.trustUsed}`) : no("R04_news_link", "source_trust_low", `trust ${p.trustUsed} below 0.30`);
  },
  // 5 position cap (also the freshness gate of 8.4a)
  (c) => {
    if (c.stale) return no("R05_position_cap", "stale_data", "account, positions or price older than 120 s, or missing");
    const t = c.i.proposal.ticker;
    const held = sum(c.positions.filter((p) => p.symbol === t).map((p) => cents(p.marketValue)));
    const pend = sum(c.i.pendingBuys.filter((p) => p.ticker === t).map((p) => valueC(p.qty, p.price)));
    const total = held + pend + c.newC;
    const n = c.rules.derived.buyLimitPct, l = c.rules.derived.capInForcePct;
    const fine = atMost(total, c.equityC, n) && atMost(total, c.equityC, l);
    const detail = `position after buy $${usd(total)} of equity $${usd(c.equityC)}; new-buy cap ${n}%, limit ${l}%`;
    return fine ? ok("R05_position_cap", detail) : no("R05_position_cap", "position_cap", detail);
  },
  // 6 cash reserve (Alpaca cash, never buying power)
  (c) => {
    if (c.stale) return no("R06_cash_reserve", "stale_data", "no fresh account data");
    const left = c.cashC - c.pendC - c.newC;
    const detail = `cash after pending buys and this buy $${usd(left)}; reserve ${c.rules.params.cash_reserve_pct}% of $${usd(c.equityC)}`;
    return left * 10_000 >= bp(c.rules.params.cash_reserve_pct) * c.equityC ? ok("R06_cash_reserve", detail) : no("R06_cash_reserve", "cash_reserve", detail);
  },
  // 7 open positions
  (c) => {
    const t = c.i.proposal.ticker;
    const set = new Set([...c.positions.map((p) => p.symbol), ...c.i.openTradeTickers, ...c.i.pendingBuys.map((p) => p.ticker)]);
    const after = set.size + (set.has(t) ? 0 : 1), max = c.rules.params.max_open_positions;
    const detail = `${after} positions after this buy, max ${max}`;
    return after <= max ? ok("R07_open_positions", detail) : no("R07_open_positions", "max_positions", detail);
  },
  // 8 sector
  (c) => {
    const held = sum(c.positions.filter((p) => c.secOf(c.i.sectorOfHeld[p.symbol]) === c.sector).map((p) => cents(p.marketValue)));
    const pend = sum(c.i.pendingBuys.filter((p) => c.secOf(p.sector) === c.sector).map((p) => valueC(p.qty, p.price)));
    const total = held + pend + c.newC;
    const detail = `${c.sector} after buy $${usd(total)}; max ${c.rules.params.max_sector_pct}% of $${usd(c.equityC)}`;
    return atMost(total, c.equityC, c.rules.params.max_sector_pct) ? ok("R08_sector_cap", detail) : no("R08_sector_cap", "sector_cap", detail);
  },
  // 9 allowed and not held
  (c) => {
    const t = c.i.proposal.ticker.toUpperCase();
    const p = c.rules.params;
    const up = (xs: string[]) => xs.map((x) => x.toUpperCase());
    if ([...up(p.blocked_tickers), ...up(c.i.blockedTickers)].includes(t)) return no("R09_ticker_allowed", "ticker_blocked", `${t} is blocked`);
    if (up(p.blocked_sectors).includes(c.sector.toUpperCase())) return no("R09_ticker_allowed", "sector_blocked", `sector ${c.sector} is blocked`);
    const held = c.positions.some((x) => x.symbol.toUpperCase() === t) || up(c.i.openTradeTickers).includes(t)
      || c.i.pendingBuys.some((x) => x.ticker.toUpperCase() === t);
    if (held) return no("R09_ticker_allowed", "already_held", `${t} is held or has a live trade or pending order`);
    const ins = c.i.market.instrument;
    if (!ins || ins.assetClass !== "us_equity" || !ins.tradable || ins.isEtf) {
      return no("R09_ticker_allowed", "instrument_not_allowed", "not a tradable US stock (no ETFs, no OTC)");
    }
    return ok("R09_ticker_allowed", "allowed");
  },
  // 10 halts and brakes
  (c) => {
    const h = evaluateHalts({ equity: c.equityC / 100, baseEquity: c.i.equityRef.baseEquity, peakEquity: c.i.equityRef.peakEquity,
      params: c.rules.params, activeBrakes: c.i.activeBrakes, now: c.i.now });
    if (c.stale && !c.i.recon) return no("R10_halts", "stale_data", "no equity to measure halts");
    if (h.dailyLoss) return no("R10_halts", "halt_daily_loss", `daily loss ${h.dailyLossPct?.toFixed(4)}% (halt at ${c.rules.params.daily_loss_halt_pct}%) or latched today`);
    if (h.drawdown) return no("R10_halts", "halt_drawdown", `drawdown ${h.drawdownPct?.toFixed(4)}% (halt at ${c.rules.params.drawdown_halt_pct}%) or latched`);
    const other = c.i.activeBrakes.find((b) => b.brake !== "halt");
    if (other) {
      const code = other.brake === "order_breaker" ? "brake_order_breaker" : other.brake === "auditor" ? "brake_auditor" : "brake_other";
      return no("R10_halts", code, `brake ${other.brake} is active`);
    }
    return ok("R10_halts", "no halt or brake");
  },
  // 11 floors
  (c) => {
    const p = c.rules.params, adv = c.i.market.avgDollarVolumeUsd;
    if (cents(c.price) < cents(p.min_price_usd)) return no("R11_floors", "min_price", `price ${c.price} below ${p.min_price_usd}`);
    if (adv === null || cents(adv) < cents(p.min_avg_dollar_volume_usd)) return no("R11_floors", "min_liquidity", `20-day average dollar volume ${adv} below ${p.min_avg_dollar_volume_usd}`);
    if (c.qty < 1 || c.newC < cents(p.min_trade_size_usd)) return no("R11_floors", "min_trade_size", `${c.qty} shares = $${usd(c.newC)}, minimum $${p.min_trade_size_usd}`);
    return ok("R11_floors", `${c.qty} shares = $${usd(c.newC)}`);
  },
  // 12 not chasing
  (c) => {
    const dec = cents(c.i.proposal.decisionPrice), now = cents(c.price), lim = c.rules.params.skip_if_above_decision_price_pct;
    const detail = `price ${c.price} vs decision price ${c.i.proposal.decisionPrice}, limit +${lim}%`;
    return now * 10_000 <= dec * (10_000 + bp(lim)) ? ok("R12_price_near_decision", detail) : no("R12_price_near_decision", "price_moved", detail);
  },
  // 13 free-text instructions (AI unavailable means refused, 7.4)
  (c) => {
    if (c.rules.customInstructions.length === 0) return ok("R13_custom_instructions", "no custom instructions");
    const v = c.i.proposal.compliance;
    if (v === "allowed") return ok("R13_custom_instructions", "compliance allowed");
    if (v === "blocked") return no("R13_custom_instructions", "custom_instruction", "blocked by Karthik's instruction");
    return no("R13_custom_instructions", "compliance_unavailable", "instructions exist but no compliance verdict");
  },
];

/** The 13 checks for an exact share count. Tests and `execute` re-checks use this; sizing happens in runRiskChecks. */
export function evaluateBuy(input: RiskInput, qty: number): RiskPass | RiskFail {
  const c = context(input, qty);
  const results = checks.map((f) => f(c));
  const bad = results.find((r) => !r.pass);
  if (bad) return { pass: false, failed: bad.id, code: bad.code as RefusalCode, results };
  return {
    pass: true, qty, dollars: c.newC / 100, dataFreshAt: c.oldest as Date, checkedAt: input.now, results,
  } as RiskPass; // the brand is a type-level seal: only this function builds a RiskPass
}

/** Sizes the buy (policy section 2, cash-based, floored, never increased after `plannedQty`) and runs the checks. */
export function runRiskChecks(input: RiskInput): RiskPass | RiskFail {
  const qty = input.recon === null ? 0 : sizeQty({
    tier: input.proposal.tier, trust: input.proposal.trustUsed, equity: input.recon.account.equity,
    price: input.market.latestPrice ?? 0, rules: input.rules, plannedQty: input.plannedQty,
  });
  return evaluateBuy(input, qty);
}

/** Rows for risk_events: the failure (rule_id = refusal code) with the other failing codes in `detail`. */
export function riskEventRows(cycleId: number | null, ticker: string, r: RiskPass | RiskFail, at: Date) {
  if (r.pass) return [];
  const first = r.results.find((x) => !x.pass)!;
  const others = r.results.filter((x) => !x.pass && x !== first).map((x) => x.code);
  const detail = `${first.detail}${others.length ? ` | also failed: ${others.join(", ")}` : ""}`;
  return [{ cycle_id: cycleId, ticker, rule_id: r.code, detail, at }];
}

export async function recordRiskResult(
  db: PgDatabase<PgQueryResultHKT, typeof schema>, cycleId: number | null, ticker: string, r: RiskPass | RiskFail, at: Date,
): Promise<void> {
  const rows = riskEventRows(cycleId, ticker, r, at);
  if (rows.length > 0) await db.insert(risk_events).values(rows);
}
