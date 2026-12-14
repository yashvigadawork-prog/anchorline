// Spec Part 4.5: starting parameters, stored as the first rule version.
// min_quality_score is null on purpose: "set by financial-analyst" (not yet decided).
export const STARTING_PARAMS = {
  max_position_pct: 8,
  hard_cap_pct: 10,
  cap_exit_trigger_pct: 9.5,
  position_size_pct_by_tier: { A: 8, B: 6, C: 4 },
  cash_reserve_pct: 10,
  max_open_positions: 10,
  max_hold_trading_days: 3,
  stop_loss_pct: 4,
  take_profit_pct: 6,
  max_sector_pct: 30,
  daily_loss_halt_pct: 2,
  drawdown_halt_pct: 8,
  min_price_usd: 5,
  min_avg_dollar_volume_usd: 20_000_000,
  min_trade_size_usd: 1000,
  skip_if_above_decision_price_pct: 3,
  target_completed_trades: 20,
  min_quality_score: null as number | null,
} as const;

export const STARTING_RULE_NOTE = "Starting parameters (spec Part 4.5)";
