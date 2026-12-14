// Rule version parameters (spec 4.5, docs/TRADING_POLICY.md section 1). Pure types, no I/O.
import { z } from "zod";

const pct = z.number().finite().min(0);
export const RuleParamsSchema = z.object({
  max_position_pct: pct, // new-buy cap
  hard_cap_pct: pct.positive(), // L
  cap_exit_trigger_pct: pct, // derived: L - 0.5
  position_size_pct_by_tier: z.object({ A: pct, B: pct, C: pct }),
  cash_reserve_pct: pct,
  max_open_positions: z.number().int().min(1),
  max_hold_trading_days: z.number().int().min(1),
  stop_loss_pct: pct.positive(),
  take_profit_pct: pct.positive(),
  max_sector_pct: pct,
  daily_loss_halt_pct: pct.positive(),
  drawdown_halt_pct: pct.positive(),
  min_price_usd: pct,
  min_avg_dollar_volume_usd: pct,
  min_trade_size_usd: pct,
  skip_if_above_decision_price_pct: pct,
  target_completed_trades: z.number().int().min(0),
  min_quality_score: z.number().finite().nullable(),
  // Not in the seed row (Part 4.5 list); filled by Karthik's emails. Defaults keep old rows valid.
  blocked_tickers: z.array(z.string()).default([]),
  blocked_sectors: z.array(z.string()).default([]),
  new_entries_paused: z.boolean().default(false),
});
export type RuleParams = z.infer<typeof RuleParamsSchema>;

export interface ActiveRules {
  versionId: number;
  effectiveFrom: Date;
  params: RuleParams;
  customInstructions: string[];
  derived: { capInForcePct: number; capExitTriggerPct: number; buyLimitPct: number };
}
