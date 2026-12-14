// Spec Part 4.6: absolute ceilings. No email, justification or AI judge can go beyond these.
// Code constants only: they are never read from the database and never part of a rule version.
export const ABSOLUTE_CEILINGS = {
  max_position_pct: 20,
  max_loss_at_stop_pct: 2, // stop % x position % of the portfolio
  max_stop_loss_pct: 10, // a stop is always present and no wider than this
  max_hold_trading_days: 5,
  min_cash_reserve_pct: 2, // and cash is never negative
  max_open_positions: 20,
} as const;

// Position limit (hard cap, H4): Karthik may raise it to 10 with a plain YES (Tier 2), to 20 only with a
// reason and a challenge (Tier 3, Part 11.3). 20 is the Part 4.6 ceiling. Separate exports on purpose: the
// object above is compared whole by tests.
export const HARD_CAP_TIER2_MAX_PCT = 10;
export const HARD_CAP_CEILING_PCT = 20;
