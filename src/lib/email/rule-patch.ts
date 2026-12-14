// Turns the email analyzer's patch (Prompt D fields) into rule parameter patches, split into units that are tiered separately.
// Pure. Code decides tiers (classifyChange); the AI never does.
import { classifyChange, type ChangeTier } from "@/lib/rules/change";
import type { RuleParams } from "@/lib/rules/types";
import { SECTORS } from "@/prompts/shared";
import type { EmailOutput } from "@/prompts/email-analyzer";

export interface Unit { field: string; patch: Partial<RuleParams>; tier: ChangeTier; why: string; text: string }
export interface Split { units: Unit[]; liquidate: boolean; unsupported: string[]; customInstructions: string[] }

const uniq = (a: string[]) => [...new Set(a.map((s) => s.toUpperCase()))];

export function splitPatch(cur: RuleParams, p: NonNullable<EmailOutput["patch"]>, custom: string[]): Split {
  const raw: { field: string; patch: Partial<RuleParams>; text: string }[] = [];
  const add = (field: string, patch: Partial<RuleParams>, text: string) => raw.push({ field, patch, text });
  if (p.max_position_pct !== null) add("hard_cap_pct", { hard_cap_pct: p.max_position_pct }, `largest position limit ${cur.hard_cap_pct}% to ${p.max_position_pct}%`);
  if (p.max_hold_trading_days !== null) add("max_hold_trading_days", { max_hold_trading_days: p.max_hold_trading_days }, `hold limit ${cur.max_hold_trading_days} to ${p.max_hold_trading_days} trading days`);
  if (p.max_open_positions !== null) add("max_open_positions", { max_open_positions: p.max_open_positions }, `open positions ${cur.max_open_positions} to ${p.max_open_positions}`);
  if (p.cash_reserve_pct !== null) add("cash_reserve_pct", { cash_reserve_pct: p.cash_reserve_pct }, `cash reserve ${cur.cash_reserve_pct}% to ${p.cash_reserve_pct}%`);
  if (p.stop_loss_pct !== null) add("stop_loss_pct", { stop_loss_pct: p.stop_loss_pct }, `stop-loss ${cur.stop_loss_pct}% to ${p.stop_loss_pct}%`);
  if (p.take_profit_pct !== null) add("take_profit_pct", { take_profit_pct: p.take_profit_pct }, `take-profit ${cur.take_profit_pct}% to ${p.take_profit_pct}%`);
  if (p.blocked_tickers?.length) add("blocked_tickers", { blocked_tickers: uniq([...cur.blocked_tickers, ...p.blocked_tickers]) }, `block ${p.blocked_tickers.join(", ")}`);
  if (p.unblock_tickers?.length) add("blocked_tickers", { blocked_tickers: uniq(cur.blocked_tickers).filter((t) => !p.unblock_tickers!.map((x) => x.toUpperCase()).includes(t)) }, `unblock ${p.unblock_tickers.join(", ")}`);
  if (p.blocked_sectors?.length) add("blocked_sectors", { blocked_sectors: [...new Set([...cur.blocked_sectors, ...p.blocked_sectors])] }, `block sectors ${p.blocked_sectors.join(", ")}`);
  if (p.unblock_sectors?.length) add("blocked_sectors", { blocked_sectors: cur.blocked_sectors.filter((s) => !p.unblock_sectors!.includes(s as never)) }, `unblock sectors ${p.unblock_sectors.join(", ")}`);
  if (p.allowed_sectors_only?.length) add("blocked_sectors", { blocked_sectors: SECTORS.filter((s) => !p.allowed_sectors_only!.includes(s)) }, `trade only ${p.allowed_sectors_only.join(", ")}`);
  if (p.pause_new_entries) add("new_entries_paused", { new_entries_paused: true }, "pause new buys");
  else if (p.resume_new_entries) add("new_entries_paused", { new_entries_paused: false }, "resume new buys");
  // one unit per field: the last request on a field wins inside one email
  const byField = new Map(raw.map((u) => [u.field, u]));
  const units = [...byField.values()].map((u) => {
    const v = classifyChange(cur, u.patch);
    return { ...u, tier: v.tier, why: v.fields.map((f) => `${f.field}: ${f.why}`).join("; ") } as Unit;
  });
  const unsupported = p.min_conviction_tier ? ["minimum conviction tier (not a setting in this system)"] : [];
  return { units, liquidate: p.liquidate_all === true, unsupported, customInstructions: custom };
}

/** Plain risk numbers for the challenge email (computed by code, 11.3). */
export function riskNumbersFor(cur: RuleParams, u: Unit, equity: number): string[] {
  const out: string[] = [];
  const pos = u.patch.hard_cap_pct ?? cur.hard_cap_pct;
  if (u.patch.hard_cap_pct !== undefined) {
    out.push(`If your largest position fell 50% overnight, the portfolio would lose about ${(pos * 0.5).toFixed(1)}% instead of ${(cur.hard_cap_pct * 0.5).toFixed(1)}%.`);
    out.push(`A stop-out at ${cur.stop_loss_pct}% on a position that size would cost about ${((pos * cur.stop_loss_pct) / 100).toFixed(2)}% of the portfolio (about $${Math.round((equity * pos * cur.stop_loss_pct) / 10000).toLocaleString("en-US")}).`);
    out.push("It touches the committee rule that no stock may be above 10% of the portfolio (H4).");
  }
  if (u.patch.stop_loss_pct !== undefined) out.push(`One stop-out would cost about ${((cur.hard_cap_pct * u.patch.stop_loss_pct) / 100).toFixed(2)}% of the portfolio at the largest position size.`);
  if (u.patch.max_hold_trading_days !== undefined) out.push(`Positions could be held ${u.patch.max_hold_trading_days} trading days. The committee rule is to sell within 3 trading days (H3).`);
  if (u.patch.cash_reserve_pct !== undefined) out.push(`Less cash would be kept back: ${u.patch.cash_reserve_pct}% instead of ${cur.cash_reserve_pct}%. The committee rule is to never run out of cash (H5).`);
  if (out.length === 0) out.push(`This makes the system take more risk than today: ${u.text}.`);
  return out;
}
