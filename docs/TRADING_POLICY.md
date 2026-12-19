# Trading policy (Step 3: rule version 1, risk checks, cap protection, halts, exits)

Owner: financial-analyst. Written 13 Dec 2026. Source of truth: `ANCHORLINE_BUILD_SPEC.md` Parts 4.4 to 4.6, 8, 11.3, 12, 15.3; `CLAUDE.md` decisions D1 to D12 and Step 3 decisions A to D.
This is a policy for a paper-money pilot. **Nothing here is investment advice.**
Not in this version (later steps): candidate scoring, pace logic, quality floor, "already priced in" and earnings thresholds (Step 4), source-trust update formula (Step 8), outcome-metric definitions (Part 8.5), stop-width review against Kaminski and Lo [S4].

Words used: **E** = account equity from Alpaca (cash + market value of positions). **Cash** = Alpaca `cash`, never `buying_power` (paper accounts are margin accounts, VERIFIED_FACTS 43). **Pending buy** = any buy order not yet fully filled (remaining qty × latest price), plus buys already approved earlier in the same plan. **L** = the position limit in force (`hard_cap_pct`).

**Arithmetic rule for the code.** Use exact decimals (or integer cents). Never round a percentage before comparing. Compare by cross-multiplying, for example "position ≥ 9.5%" is `value × 1000 >= 95 × E`. Every boundary in this file assumes that.

---

## 1. Rule version 1 (spec 4.5) and ceilings (spec 4.6)

| Parameter | v1 | Why this number (and how sure) | Ceiling (4.6) |
|---|---|---|---|
| `hard_cap_pct` (L) | 10 | H4, the committee's rule. Fixed by the assignment | 20 |
| `cap_exit_trigger_pct` | 9.5 | Always L − 0.5 (decision D). 0.5 points of room for a 15-minute check interval. Judgment | derived from L |
| `max_position_pct` (new-buy cap) | 8 | D3. Always ≤ L − 2.0 (section 3). An 8% buy needs about a **20.7%** rise to reach 9.5% (the spec's "19%" ignores that E rises too; worked in C05). Judgment | L − 2.0 (so 18 at L = 20) |
| Tier sizes A / B / C | 8 / 6 / 4 % | Spec 4.5. Worst stop-out at A: 8% × 4% = 0.32% of the portfolio. Judgment, no source | each ≤ new-buy cap (clamped) |
| Trust scale on size | `min(1, trust / 0.80)` | Spec says "scaled by source trust" but gives no formula. 0.80 is the top of the Tier 2 starting trust (9.2), so filings and major press get full size; a Tier 3 source (0.55 to 0.60) gets 69 to 75%; the lowest primary trust (0.30) gets 37.5%. A trust drop after one loss shrinks the next size visibly (H10). Judgment, low certainty, revisit in Step 8 | none |
| `cash_reserve_pct` | 10 | Leaves room for a fill above the quoted price and for fees. 10 positions × 8% = 80% + 10% reserve fits. Judgment | min 2, cash never negative |
| `max_open_positions` | 10 | Inside the 8 to 10 stock range from Evans and Archer [S5]. Arithmetic: 20 trades in 5 days with 3-day holds needs about 5 entries a day | 20 |
| `max_hold_trading_days` | 3 | H3 and D1 | 5 |
| `stop_loss_pct` | 4 | Risk control, not a return source [S4]. 4% × 8% = 0.32% per stop-out. Not yet tested against volatility (open item) | 10, and stop × new-buy cap ≤ 2% of portfolio |
| `take_profit_pct` | 6 | 1.5 × the stop. Sells a winner long before 9.5% (needs +20.7%). Judgment | none |
| `max_sector_pct` | 30 | Limits one shared shock (for example a sector-wide sell-off) to about 30% × the move. Judgment | none |
| `daily_loss_halt_pct` | 2 | About six full stop-outs in one day. Judgment | none (see Q4) |
| `drawdown_halt_pct` | 8 | Same as the largest single position. Judgment | none (see Q4) |
| `min_price_usd` | 5 | Below $5 spreads are wide and moves are erratic. Convention | none |
| `min_avg_dollar_volume_usd` | 20,000,000 | A $8,000 order is at most 0.04% of a day's trading, so the order itself does not move the price. Judgment. **Must be measured on consolidated volume, see Q7** | none |
| `min_trade_size_usd` | 1,000 | A smaller trade cannot teach the trust loop anything and costs a whole trade slot. Judgment | none |
| `skip_if_above_decision_price_pct` | 3 | Stops chasing a move already made. Used in 4.6 to derive the 2% cash ceiling | none |
| `target_completed_trades` | 20 | Soft goal (Part 4.3) | none |
| `min_quality_score` | null | Set in Step 4 with the scoring formula. Not used by any Step 3 check | none |
| `blocked_tickers`, `blocked_sectors` | empty | Filled by Karthik's emails | none |
| `new_entries_paused` | false | Karthik's pause switch (11.3 Tier 1) | none |

### How a rule version changes
- A rule version is immutable. A change creates a new row in `rule_versions` (spec 12) with `created_by`, `source_email_id` and a `note`. The old one stays for the audit.
- Every check reads the rule version in force at that moment. A trade stores `rule_version_id` of its entry.
- The loader refuses to save a version that breaks any ceiling in `src/lib/risk/ceilings.ts` or the invariants `cap_exit_trigger_pct = L − 0.5` and `max_position_pct ≤ L − 2.0`. Ceilings are code constants, never read from the database, never changed by email, AI or judge.
- Tier of a change (code decides; 11.3). A mixed email is split by field. The tier of a field is the highest tier any of its tests below gives.

| Field | Tier 1 (applies at once) | Tier 2 (reply YES) | Tier 3 (reason + challenge) | Never |
|---|---|---|---|---|
| L (position limit) | lower | raise, result ≤ 10 | 10 < result ≤ 20 | > 20 |
| new-buy cap | lower | raise, result ≤ L − 2.0 | n/a: raising it above L − 2.0 means raising L (see Q1) | > 18 |
| Tier sizes A/B/C | lower | raise (always clamped by the new-buy cap) | | |
| `cash_reserve_pct` | raise | lower, result ≥ 5 | 2 ≤ result < 5 | < 2 |
| `max_open_positions` | lower (≥ 1) | raise, result ≤ 20 | | > 20 |
| `max_hold_trading_days` | lower (≥ 1) | raise, result ≤ 3 | 4 or 5 | > 5 |
| `stop_loss_pct` | lower (tighter, > 0) | wider, and new-buy cap × stop ≤ 1.00% of portfolio | 1.00% < product ≤ 2.00% | stop > 10, no stop, or product > 2.00% |
| `take_profit_pct` | any value > 0 | | | |
| blocked tickers / sectors | add | remove | | |
| pause / resume new buys | both (resume never clears an automatic halt, Q4) | | | |
| `liquidate_all` | (pause part applies at once) | yes | | |
| minimum conviction | raise | lower | | |
| custom instructions | narrow what is traded | widen what is traded | | anything in the 4.6 never-allowed row |
| Not covered by 11.3 (proposal, Q5) | halts tighter; floors raised; sector cap lowered | sector cap raised; floors lowered | | halts loosened |

Boundary examples for tests (current L = 10, new-buy 8, stop 4 unless stated): cash reserve 5 → Tier 2, 4.99 → Tier 3, 2 → Tier 3, 1.99 → never. Hold 3 → Tier 2, 4 → Tier 3, 5 → Tier 3, 6 → never. Positions 20 → Tier 2, 21 → never. L 10 → Tier 2 (if lower now), 10.01 → Tier 3, 20 → Tier 3, 20.01 → never. Stop 10 → product 0.80% → Tier 2; stop 10.01 → never. With L = 14.5 already in force (new-buy 12.5): stop 8 → product exactly 1.00% → Tier 2; stop 8.01 → 1.00125% → Tier 3. Because new-buy ≤ L − 2.0 ≤ 18 and stop ≤ 10, the product can never exceed 1.8%, so the 2% ceiling never binds on its own.

---

## 2. The 13 risk checks (spec 8.3), for every new buy

**Sizing first** (8.2: the AI picks only the tier):
1. `pct = min(tier_pct × min(1, trust / 0.80), new_buy_cap)`, where `trust` is the primary source's `current_trust` now.
2. `target_usd = E × pct / 100`.
3. `qty = floor(target_usd / price)` (whole shares, round down). `price` = latest trade price.
4. At `execute` the size is recomputed with fresh E and price, and **never increased**: `qty = min(planned_qty, floor(target_usd_fresh / price_fresh))`. Without this, a 2% rise between `decide` and the open would make an 8% plan 8.16% and fail check 5.
5. No shrinking to fit a check. If a check fails at this qty, the buy is refused. Reason: the tier is the bet; quietly changing it hides the reason.

**Evaluation.** Proposals are taken in order: tier (A, B, C), then `quant_score` high to low, then ticker A to Z. Each approved buy counts as a pending buy for the next one. Checks run in the order below. The proposal is refused at the first failure; `risk_events.rule_id` = that code; `detail` holds the numbers and the codes of any other checks that also fail. Equal to a limit **passes** unless stated. Exits never go through these checks (they go through the gate only; decisions A, B, C).

**Freshness (8.4a), applied before check 5.** Account, positions, open orders and price must be read at most 120 seconds before the check. 120 s passes, 121 s fails with `stale_data` (and the admin is alerted). Never guess.

| # | Check | Inputs | Pass when | Code on refusal |
|---|---|---|---|---|
| 1 | Paper account | broker base URL; account `status`, `trading_blocked`, `account_blocked` | URL is exactly `https://paper-api.alpaca.markets` (or SimBroker in simulation), status ACTIVE, both flags false | `paper_account` |
| 2 | Market | Alpaca calendar and clock, now | `decide`: today is a trading day and now is before today's close. `execute`: clock open and open + 5 min ≤ now ≤ open + 120 min (17 Dec 2026, approved by Yashvi: a plan made in an in-session round, `INTRADAY_ROUNDS`, may buy until close − 90 min, and goes stale 2 h after it was made; evening plans keep the 120-minute window) (8.1 "avoid the first minutes"; architecture 6.5 cut-off). Both ends inclusive | `market_closed`; `outside_buy_window` |
| 3 | Switches | `TRADING_ENABLED`, `DRY_RUN`, brake values, `new_entries_paused` | `TRADING_ENABLED=true` and all four brake values valid and not paused. With `DRY_RUN=true` the plan is still built and shown (7.3); the gate (G2) stops the order | `trading_disabled`; `brakes_missing`; `entries_paused` |
| 4 | News and link | primary event; its news item `url_status`; primary source trust | event confirmed; link verified (9.4) this cycle; primary trust ≥ 0.30 (0.30 passes, 0.29 fails); a paywalled primary has an open supporting link | `link_unverified`; `source_trust_low` |
| 5 | Position cap | E; same-ticker held value + pending buy; `qty × price` | `held + pending + qty × price ≤ new_buy_cap% × E` and `≤ L% × E` | `position_cap` |
| 6 | Cash reserve | cash; all pending buys; `qty × price` | `cash − pending_buys − qty × price ≥ reserve% × E`. Pending sells add nothing until filled | `cash_reserve` |
| 7 | Open positions | distinct tickers held at Alpaca, with a pending buy, or approved earlier this plan | count + 1 (if the ticker is new) ≤ `max_open_positions`. `closing` trades count until sold | `max_positions` |
| 8 | Sector | sector of every holding and pending buy (`ticker_profiles`); unknown sectors grouped as one sector "Unknown" | `sector_held + sector_pending + qty × price ≤ max_sector% × E` | `sector_cap` |
| 9 | Allowed and not held | blocked lists; trades in planned/submitted/open/closing; asset class, exchange, tradable, ETF flag | ticker and sector not blocked; no live trade or pending order for the ticker; US equity on a main exchange, tradable, not ETF/OTC (D4, best effort) | `ticker_blocked`; `sector_blocked`; `already_held`; `instrument_not_allowed` |
| 10 | Halts and brakes | section 4; order breaker; auditor | no daily-loss halt, drawdown halt, tripped breaker or open auditor breach | `halt_daily_loss`; `halt_drawdown`; `brake_order_breaker`; `brake_auditor` |
| 11 | Floors | price; 20-day average dollar volume (mean of close × volume over the last 20 full sessions); `qty × price` | price ≥ 5.00; avg dollar volume ≥ 20,000,000; `qty ≥ 1` and `qty × price ≥ 1,000.00` | `min_price`; `min_liquidity`; `min_trade_size` |
| 12 | Not chasing | decision price (latest trade at `decide`, saved in `risk_snapshot`); price now | `price_now × 100 ≤ decision_price × (100 + 3)`. Exactly 3% above passes; one cent more fails. A lower price is allowed | `price_moved` |
| 13 | Karthik's free-text instructions | custom instructions; Prompt C verdict | no custom instructions (no AI call), or Prompt C says allowed. AI unavailable means refused (7.4) | `custom_instruction`; `compliance_unavailable` |

The order is the spec's, so a buy of a stock already held at 9.2% is recorded as `position_cap` (check 5) before `already_held` (check 9); `detail` lists both.

---

## 3. Cap protection (8.4a, D3, decision D)

**The three numbers.** Karthik sets one number, the position limit L (H4 talks about "no single stock above 10%", so his "cap" is L). Code derives:
- sell-everything trigger `T = L − 0.5`;
- new-buy cap `N ≤ T − G`, with the **gap G = 1.5 points** (the spec's own 9.5 − 8). v1: L 10, T 9.5, N 8.

**Measure** (D3): `position% = (market value held + pending buy for that ticker) / E × 100`, from Alpaca data at most 120 s old.
- position ≥ T → sell the whole position, reason `cap_protection`. No trimming.
- position > L → same sale, done at once in the current run, plus a high-severity `risk_events` row and an admin alert (hard breach). Exactly L is not a breach.
- Sequence: cancel any unfilled buy remainder, cancel the stop and wait until it is final (VERIFIED_FACTS 40), then sell. One cap exit per trade (idempotent by trade ID). `execute` runs this before any buy; `monitor` every 15 minutes.

**Why a fresh buy never starts at or above T.** Sizing floors the share count, so at the quoted price a new buy is at most N% of E, and N ≤ T − 1.5. A market fill above the quote by less than 3% still lands below T (8% × 1.03 = 8.24% < 9.5%).

**Where the spec's literal numbers make this impossible.** Spec 11.3 Tier 2 says "cap raised up to 10%". If that means the **new-buy cap** while L stays 10, then T = 9.5 and:
- any new-buy cap from 9.5 to 10 starts a buy at or above the trigger, so it would be sold on the next check (impossible);
- any new-buy cap above 8 and below 9.5 breaks the stated gap (G = 1.5); at 9%, a rise of only 6.1% triggers the sale, about the same as the 6% take-profit.
So with L = 10 the largest new buy is 8%. Tier 2 "up to 10%" can only mean raising L back to 10 after Karthik lowered it. **Question Q1** below.

**Other cases (8.4a proof list):** gap-up C05; falling account value C06; pending orders C07; stale data C08; failed sell C09. See section 6.

**Finding for the cto-architect (failed sell).** The stop is cancelled before the sale. If the sale then fails 3 times, the position has no stop until the next `monitor` run. Recommendation: if an exit fails all its tries in a run, put the GTC stop back at the old stop price before giving up for that run (gate G4 currently allows stops only for `open` trades; the trade is `closing`).

---

## 4. Halts (spec 4.5, 7.5 item 5)

**Daily-loss halt (2%).**
- Base `B` = equity in the previous trading day's `postclose` snapshot. First day with no such snapshot: the first snapshot of the day, taken before any order.
- `daily_loss% = (B − E) / B × 100`. Active when `daily_loss% ≥ 2` (exactly 2.00% halts; spec 15.3 boundary).
- Checked at `decide`, before each buy in `execute`, and at every `monitor`.
- It **latches**: once active it stays active for the rest of that trading day even if E recovers. It clears automatically at the next trading day's first run (new base).

**Drawdown halt (8%).**
- Peak `P` = highest equity in any `portfolio_snapshots` row since the pilot's first snapshot, or the current E if higher.
- `drawdown% = (P − E) / P × 100`. Active when `drawdown% ≥ 8`.
- Latches for the rest of the pilot. Only a person clears it (a script that sets `reset_by`, `reset_at` in `brake_events`, like the order breaker). Karthik's "resume new buys" does not clear it (Q4).

**When a halt is active.** No new buys: planned buys not yet sent become `cancelled`; an unfilled buy remainder is cancelled. Still allowed: every exit (stop, target, deadline, cap protection, rule change, adverse news, pilot end, `liquidate_all`), placing the GTC stop for shares already bought, cancels, reconcile, reports. A halt does **not** sell positions by itself. The same holds when `TRADING_ENABLED=false` (decision A), when a brake value is blank (decision B, also no AI) and when the order breaker trips at 100 orders (decision C). `DRY_RUN=true` blocks every order (no positions can exist).

**Stress check (judgment, not a forecast).** Five 8% positions gapping down 15% together lose 5 × 8% × 15% = 6% in one morning; stops do not protect against gaps (VERIFIED_FACTS 37). The halts stop new buys after that but cannot undo it. The real protection is size and the 30% sector cap: a sector-wide 15% gap costs at most 30% × 15% = 4.5%.

---

## 5. Exits (spec 8.4, D1)

| Code | Fires when | Notes |
|---|---|---|
| `stop_loss` | GTC stop filled at Alpaca; or backup in `monitor`: latest price ≤ stop price and the position is still held | `stop_price = ceil_to_cent(entry_avg_fill × (1 − stop%/100))`, so the loss at the stop is never wider than 4%. Placed only after the buy has fully filled (VERIFIED_FACTS 41) |
| `take_profit` | latest price × 100 ≥ entry_avg_fill × (100 + 6) | Checked by `execute` and `monitor`. Code check, no resting order |
| `cap_protection` | section 3 | |
| `rule_change` | a newly accepted rule version makes the position non-compliant (blocked ticker or sector, position ≥ new T, hold now past the new deadline) | D6: sold at the next open, or at once if the market is open |
| `adverse_news` | starting rule: a new confirmed bearish event on a held ticker, materiality ≥ 4, primary trust ≥ 0.30 | Never needs AI to run; if AI fails nothing is blocked (architecture C6). Refined in Step 4 |
| `pilot_end` | today is the deadline only because it was capped at `PILOT_END_DATE` (`CLOSE_ALL_AT_PILOT_END=true`) | |
| `time_limit` | today is the natural D1 deadline | Sold by `sweep`. A deadline already passed is sold at once by any job (and is an H3 breach) |
| `halt` | proposal Q3: sales ordered by `liquidate_all` | Halts themselves do not sell |

**Deadline (D1).** Entry day is trading day 1; deadline = close of trading day `max_hold_trading_days`, counted on the Alpaca calendar; for trades entered on or before `PILOT_END_DATE` with `CLOSE_ALL_AT_PILOT_END=true`, never later than `PILOT_END_DATE`.
- Mon 14 Dec → Wed 16 Dec, `time_limit`.
- Wed 16 Dec → Fri 18 Dec (16, 17, 18), `time_limit`.
- Thu 17 Dec → natural Mon 21 Dec, capped to Fri 18 Dec, `pilot_end`.
- Fri 18 Dec → Fri 18 Dec, `pilot_end` (same-day round trip; see Q6).
- Wed 23 Dec (after the pilot, no cap) → 23, 24 (early close), Mon 28 Dec (25 Dec holiday, weekend).
- Fri 11 Dec (before the pilot) → 11, 14, 15 → Tue 15 Dec.

**When two apply in the same run**, one sale, one stored code, in this order:
1. `stop_loss` if the stop already filled at Alpaca (a fact, not a choice);
2. `halt` (`liquidate_all`, Karthik's explicit order);
3. `rule_change`;
4. `cap_protection` (a hard breach is still logged high-severity whatever the label);
5. `stop_loss` (backup check);
6. `take_profit`;
7. `adverse_news`;
8. `pilot_end`;
9. `time_limit`.
Reason: rule and safety causes first, so the trust loop does not credit a source for a sale that the source did not cause.

---

## 6. Worked examples (test data)

Shared starting states (all with peak P = 100,000 and base B = 100,000 unless stated; prices of held and pending stocks $50; rule version v1):
- **P0**: E 100,000.00; cash 100,000.00; no positions; no orders.
- **P1**: cash 26,200.00; held T1, T2, T3 Technology 9,200 each; T4, T5 Health Care 9,200 each; T6, T7 Financials 9,200 each; T8 Energy 9,400. Positions 73,800; E 100,000.00; 8 positions.
- **P3**: P1 + pending buy T9 Utilities 184 sh ($9,200).
- **P4**: P3 + pending buy T10 Materials 20 sh ($1,000).
- **P5**: P1 + pending buy T9 Technology 8 sh ($400).
- **PH**: cash = E − 38,000; five holdings of 7,600 in five different sectors.

All other checks pass unless the row says otherwise. Each number was recomputed a second time with an independent decimal script (exact arithmetic).

| ID | Check | Inputs | Expected |
|---|---|---|---|
| W01 | sizing, 5 at limit | P0, tier A, trust 0.90, price 50.00 | 8% → $8,000 → **allow 160** (position exactly 8.00% passes) |
| W02 | sizing | P0, tier B, trust 0.70, price 123.45 | scale 0.875 → 5.25% → $5,250 → **allow 42** ($5,184.90) |
| W03 | sizing, 4 at limit | P0, tier C, trust 0.30, price 333.00 | scale 0.375 → 1.5% → $1,500 → **allow 4** ($1,332.00) |
| W04 | 11 trade size at limit | as W03, price 1,000.00 | 1 sh = $1,000.00 → **allow 1** |
| W05 | 11 trade size below | as W03, price 999.99 | 1 sh = $999.99 → **refuse `min_trade_size`** |
| W06 | 11 zero shares | as W03, price 1,500.01 | floor(1,500/1,500.01) = 0 → **refuse `min_trade_size`** |
| W07 | sizing, trust cap | P0, tier A, trust 0.95, price 50.00 | scale capped at 1 → **allow 160** |
| W08 | 4 trust below | P0, primary trust 0.29 | **refuse `source_trust_low`** |
| W09 | 1 | broker URL `https://api.alpaca.markets` | **refuse `paper_account`** |
| W10 | 2 | `decide` on Sat 19 Dec 2026 | **refuse `market_closed`** |
| W11 | 2 window | `execute`, open 14:30 UTC: now 14:35:00 / 16:30:00 / 16:30:01 / 14:34:59 | allow / allow / **refuse `outside_buy_window`** / **refuse `outside_buy_window`** |
| W12 | 3 | `TRADING_ENABLED=false`, `DRY_RUN=false` | **refuse `trading_disabled`** (exits still allowed) |
| W13 | 3 | `new_entries_paused=true` | **refuse `entries_paused`** |
| W14 | 4 | primary link `url_status` = login_wall, no open supporting link | **refuse `link_unverified`** |
| W15 | freshness | account read 120 s ago / 121 s ago | allow / **refuse `stale_data`** + admin alert |
| W16 | 5 above | P0, qty 161 at 50.00 | 8,050 = 8.05% > 8 → **refuse `position_cap`** |
| W17 | 5 pending counted | P0 + pending buy ABC 50 sh ($2,500); new ABC 120 sh at 50 | 8,500 = 8.5% → **refuse `position_cap`** |
| W18 | 5 at limit then 9 | P0 + pending buy ABC 40 sh ($2,000); new ABC 120 sh at 50 | 8.00% passes 5; **refuse `already_held`** (check 9) |
| W19 | 6 at limit | P3; new NEW Industrials 140 sh at 50 | 26,200 − 9,200 − 7,000 = 10,000 = reserve → **allow 140** |
| W20 | 6 one share below | P3; new NEW 141 sh at 50 | 9,950 < 10,000 → **refuse `cash_reserve`** |
| W21 | 6 without pending | P1; new NEW 141 sh at 50 | 19,150 → **allow 141** (shows the pending buy decided W20) |
| W22 | 7 at limit | P3; new NEW 20 sh at 50 | 8 + 1 + 1 = 10 → **allow 20** |
| W23 | 7 above | P4; new NEW2 Industrials 20 sh at 50 | cash after 15,000 OK; 8 + 2 + 1 = 11 → **refuse `max_positions`** |
| W24 | 8 at limit | P1; new Technology 48 sh at 50 | 27,600 + 2,400 = 30.00% → **allow 48** |
| W25 | 8 above | P1; new Technology 49 sh at 50 | 30.05% → **refuse `sector_cap`** |
| W26 | 8 pending counted | P5; new Technology 48 sh at 50 | 27,600 + 400 + 2,400 = 30.40% → **refuse `sector_cap`** |
| W27 | 9 | `blocked_tickers` = [XYZ]; proposal XYZ | **refuse `ticker_blocked`** |
| W28 | 9 | `blocked_sectors` = [Energy]; proposal in Energy | **refuse `sector_blocked`** |
| W29 | 10 daily at limit | PH, B 100,000, E 98,000.00 | loss 2.00% → **refuse `halt_daily_loss`** |
| W30 | 10 daily below | PH, B 100,000, E 98,000.01; tier A, trust 0.90, 50.00 | loss 1.99999% → 8% of E = 7,840.0008 → **allow 156** ($7,800) |
| W31 | 10 drawdown at limit | PH, P 105,000, B 98,000, E 96,600.00 | drawdown 8.00% (daily 1.43%) → **refuse `halt_drawdown`** |
| W32 | 10 drawdown below | PH, P 105,000, B 98,000, E 96,600.01; tier A, 0.90, 50.00 | 7.99999% → 7,728.0008 → **allow 154** ($7,700) |
| W33 | 10 latch | daily halt tripped 15:00 UTC at E 97,900; 15:15 E 99,500 | **refuse `halt_daily_loss`** still; next trading day: cleared |
| W34 | 11 price at limit | P0, tier A, 0.90, price 5.00, ADV 20,000,000 | **allow 1,600** ($8,000) |
| W35 | 11 price below | price 4.99 | **refuse `min_price`** |
| W36 | 11 liquidity below | ADV 19,999,999.99 | **refuse `min_liquidity`** |
| W37 | 12 at limit + resize | P0, tier A, 0.90; decided at 100.00 (planned 80); price at execute 103.00 | 3.00% passes; qty = min(80, floor(8,000/103)) = **allow 77** ($7,931.00) |
| W38 | 12 above | as W37, price 103.01 | **refuse `price_moved`** |
| W39 | 12 lower price | as W37, price 97.00 | floor(8,000/97) = 82, never above plan → **allow 80** ($7,760) |
| W40 | 13 | custom instruction "no defence companies"; Prompt C: blocked | **refuse `custom_instruction`** |
| W41 | 13 | custom instruction exists; Prompt C fails after retries and fallback | **refuse `compliance_unavailable`** |
| W42 | 13 none | no custom instructions | pass, no AI call |
| W43 | plan order | P0; 11 tier B proposals, trust 0.90, price 50, 11 different sectors | first 10 **allow 120** each ($6,000); 11th **refuse `max_positions`** (cash after 10 = 40,000) |
| C01 | cap | E 100,000; position 9,400 | 9.40% → hold |
| C02 | cap at trigger | position 9,500 | 9.50% → **sell all, `cap_protection`** |
| C03 | cap at L | position 10,000 | 10.00% → **sell all, `cap_protection`**, not a breach |
| C04 | hard breach | position 10,001 | 10.001% → **sell at once, `cap_protection`**, high-severity row, admin alert |
| C05 | gap-up | bought 160 at 50.00, cash 92,000; opens at 60.00 / 62.50 | 9,600 / 101,600 = 9.449% → hold, but **sell `take_profit`**; 10,000 / 102,000 = 9.804% → **sell `cap_protection`** (beats take-profit) |
| C06 | falling E | position 8,000 unchanged; E 84,210.52 / 84,210.53 | 9.500001% → **sell `cap_protection`** / 9.4999996% → hold. (Drawdown halt also active: stops buys, sells nothing) |
| C07 | pending counted | ordered 160, filled 150 at 50.00, 10 still open; price 60.50; E = 92,500 + 9,075 = 101,575 | (9,075 + 605) / 101,575 = 9.530% → **cancel the 10-share remainder, sell 150, `cap_protection`**. Without the pending part it would be 8.934% (wrong: hold) |
| C08 | stale | account data 150 s old, re-read fails | no buys (`stale_data`), no cap decision from old numbers, admin alert; GTC stop still in place; next `monitor` retries |
| C09 | failed sell | stop cancelled; sell refused 3 times | trade stays `closing`; admin alert; dashboard warning; next `monitor` retries with a new suffixed ID; no second `cap_protection` record; see the stop finding in section 3 |
| K01 | v1 | L 10 | T 9.5, N 8 |
| K02 | Tier 1 email "limit 6%" | P0-sized E 100,000; held X at 7.2%, Y at 5.4% | T 5.5, N 4.0. X: **sell at next open, `rule_change`**; Y kept. New tier A, 0.90, 50.00 → min(8, 4) = 4% → **allow 80** ($4,000) |
| K03 | Tier 2 email "limit back to 10%" (from 6) | | asks YES; after YES: T 9.5, N 8 |
| K04 | email "new buys up to 9%", L 10 | | 9 > L − 2.0 = 8 → not possible inside a 10% limit (Q1) |
| K05 | Tier 3 accepted, L 15 | | T 14.5, N 13. Tier sizes stay 8/6/4 unless changed (Q2). Loss at stop 13 × 4% = 0.52% |
| K06 | ceiling | L 20 / 20.01 | T 19.5, N 18, Tier 3 / **never allowed** |
| K07 | very low L | Tier 1 email "limit 3%": T 2.5, N 1.0. E 100,000, tier A, 50.00 / E 99,000 | $1,000 → **allow 20** / $990 → 19 sh = $950 → **refuse `min_trade_size`**. L ≤ 2 gives N ≤ 0: no new buys; the reply to Karthik says so |
| X01 | stop and target | fill 52.37 | stop 50.28 (5,237 × 96 = 502,752 → ceil 5,028 cents; loss 3.99%); backup sells at 50.28, holds at 50.29. Target 55.5122: 55.51 holds, 55.52 **sells `take_profit`** |

Rise needed to go from N to T (E grows with the gain): 8 → 9.5: 20.7%; 9 → 9.5: 6.1%; 13 → 14.5: 13.5%; 18 → 19.5: 10.4%; 4 → 5.5: 39.7%. Formula `r = (T − N) / (N × (1 − T/100))`, all in percent.

---

## 7. Ambiguities and conflicts for the Build Lead (not decided here)

| # | Spec Parts | Problem | Smallest fix proposed |
|---|---|---|---|
| Q1 | 11.3 Tier 2 vs decision D, 8.4a | "Cap raised up to 10%" cannot apply to new buys while the limit is 10%: at 9.5% or more a new buy is sold at once; above 8% the safety gap shrinks. **Question for Yashvi: "If Karthik asks for new buys above 8% but keeps the 10% limit, should the system say no and explain, or allow it with a smaller safety gap?"** | Say no and explain; read "cap up to 10%" as the limit L. Higher new buys need L above 10 (Tier 3) |
| Q2 | 4.5, 11.3 | Tier sizes (8/6/4) are fixed. Raising the limit to 15% changes nothing unless tier sizes rise too | Keep them fixed and clamped; Karthik can change sizes as a separate field (Tier 2) |
| Q3 | 8.4 exit codes | `halt` exit code has no defined trigger; halts only stop buys | Use `halt` for `liquidate_all` sales |
| Q4 | 11.3 Tier 1 vs 7.5, CLAUDE.md "brakes never weakened" | "Resume new buys" is Tier 1, and halt levels are not in the tier table, so an email could undo or loosen a brake | Resume only undoes Karthik's own pause; a drawdown halt is cleared only by a person; loosening a halt is never allowed by email; tightening is Tier 1 |
| Q5 | 11.3 | Sector cap, price/liquidity/size floors, chase limit and trade target have no tier | Tightening Tier 1, loosening Tier 2 (table in section 1) |
| Q6 | D1, D9 | A buy on 18 Dec (or any day where the deadline equals the entry day) is sold the same afternoon: a few hours' hold, costs with little chance to work | Ask Yashvi whether to skip new buys when the deadline is the entry day. Default without an answer: allowed (spec literal) |
| Q7 | 4.5 liquidity floor; VERIFIED_FACTS 45 | Paper accounts get IEX market data. IEX volume is a small share of all US volume, so a $20M floor measured on IEX bars would block almost every stock | backend-engineer verifies in Alpaca docs whether daily bars can be read with the consolidated (SIP) feed on this plan; if not, scale or replace the floor and tell Yashvi before Step 4 |
| Q8 | 15.0 K2, 15.3, 11.3 Tier 3 | The auditor and kill criterion K2 use a fixed 10%, but Tier 3 allows Karthik to raise the limit to 20% | Auditor checks against the limit in force at snapshot time (10% unless a Tier 3 change was accepted) |
| Q9 | 7.2 `sweep` 20:30 UTC | On early-close days (24 Dec closes 18:00 UTC) a fixed 20:30 sweep is after the close: H3 breach. Outside the pilot week but D9 allows trading then | Sweep at the calendar close minus 30 minutes (cto-architect to confirm in architecture) |
| Q10 | 8.4a "19% rise" | Correct figure is about 20.7% (E rises with the gain). Wording only | Use 20.7% in the README |

Reference point for Karthik (4.6 note): under the EU UCITS 5/10/40 rule, holdings above 5% may total at most 40%. Ten 8% positions total 80%. The pilot is not a UCITS fund; this is context, not a limit.

## 7a. Q4 decided by Yashvi (13 Dec 2026): emails never remove a halt, and the reply says so
- Karthik's emails may pause trading or tighten limits. They can never remove or loosen a halt (daily-loss 2%, drawdown 8%). Only a person clears the drawdown halt, from the system. Cancelling Karthik's own earlier pause by email is allowed.
- **The reply email must explain this** whenever a request is refused for this reason (Step 9 builds it; the reply is plain text written by code, not by the AI, so the wording cannot drift). Template:
  > Your request to resume new buying was not applied. An automatic safety stop is active ([daily loss above 2% | fall of 8% from the peak]). This protection cannot be switched off by email. [The daily-loss stop ends on its own at the start of the next trading day. | The drawdown stop can be cleared only by a person in the system.] Open positions are still being managed and sold as planned. Your other instructions in this email were handled as follows: [list].
  (The bracketed lines come from the halt that is active; the exact reset rule follows section 4.)
- The daily report also says "New buying is stopped by an automatic safety stop" with the reason while a halt is active.

## 7b. Q1 and Q6 decided by Yashvi (13 Dec 2026, defaults)
- **Q1:** a Karthik request for new buys above 8% while the limit is 10% is refused with a plain explanation (the buy-to-trigger gap would be lost); 'cap up to 10%' is read as the overall limit L.
- **Q6:** new buys on 18 Dec are allowed (spec literal), even though they are sold the same afternoon.

---

# Steps 6 to 8 policy (written 13 Dec 2026, financial-analyst)

Covers the items architecture 14.8 assigns to this file: quant score and pace (8.2), the priced-in threshold (9.6), the daily-loss base equity (4.5, 7.5 item 5), and the learning step with the SPY adjustment (9.5). These replace the "not in this version" line at the top for those four items. Every example below was recomputed with exact fractions in a separate script. Nothing here is investment advice. All numbers are judgment unless a source is named; none is fitted to data (there is no data yet).

**Arithmetic.** Money in integer cents. Percent moves in integer hundredths of a point. Trust in integer basis points (0.7650 = 7650). Compare by cross-multiplying, as in the arithmetic rule at the top. The quant score is not money: compute it as a double and round it to 2 decimals (`Math.round(x * 100) / 100`) before comparing; the worked examples avoid half-cent ties.

## 8. Quant score and pace (spec 8.2; `computeQuantScore`, `scoreThreshold`)

### 8.1 Who is scored
Only events that are bullish, have a `primary_ticker`, and come from an item with `is_tradeable_event = true`. Bearish and neutral events are never entries (8.1); they feed exits only. Every scored event is ranked; the score never sets size (size = tier × trust scale, section 2).

### 8.2 Formula (0 to 100)
Hard zeros: `confirmed = false` → 0 (rumours are skipped, 8.1). `novelty = 'repeat'` → 0 (repeats are skipped, 8.1).
Otherwise the sum of six parts:

| Part | Value (0 to 1) | Weight | Why |
|---|---|---|---|
| Importance | `(materiality − 1) / 4` | 30 | The size of the news is the main driver of a 1 to 3 day move |
| Surprise | `(surprise − 1) / 4` | 25 | Expected news is already in the price; only the surprise moves it |
| Source trust | `clamp((t − 3000) / 6000, 0, 1)`, `t = round(trust × 10000)` | 20 | 0 at the 0.30 primary line, 1 at 0.90 (Tier 1 start). This is the channel through which learning (section 11) changes ranking |
| Novelty | new 1, follow_up 0.5 | 10 | A follow-up adds detail but is partly known |
| Priced in (AI reading of the text) | low 1, medium 0.5, high 0 | 5 | Small weight: it is the AI's reading of the text; the measured move (next row) is the code's own check |
| Room left | `movePct` null → 0.5; else `1 − min(1, max(0, movePct) / 6)` | 10 | A rise since the news uses up the room to the 6% take-profit. A fall is handled by the priced-in check (section 9), not here. Unknown move scores below any known small move, so `priced_in_unknown` ranks lower (9.6) |

Weights sum to 100. **Certainty: low.** The weights are a reasoned ordering (importance > surprise > trust > the rest), not a measurement. Revisit only with the skipped-candidate sample after day 1, not on single trades.

### 8.3 Threshold and pace (`scoreThreshold`)
- `floor` = rule param `min_quality_score` = **45**. **Rule v1 currently has `null`**: it must be set to 45 by a new rule version (or the seed before go-live); the code must treat `null` as 45, never as 0.
- `base` = **55** (code constant). Effective base = `max(55, floor)`, so a raised floor is never undercut.
- Pass: `score > threshold` (spec 8.2 says "above"; equal fails).
- Normal pace `R = 4` completed trades per session (20 trades / 5 pilot sessions).
- `sessionsLeft` = Alpaca trading sessions from the session being planned through `PILOT_END_DATE`, inclusive (14 Dec → 5, 18 Dec → 1, after 18 Dec → 0).
- `remaining = max(0, target − completed − open)`. Open trades count as future completions: every open trade is forced to close by its deadline (D1, 18 Dec).
- If `sessionsLeft ≤ 0` or `remaining − R × sessionsLeft ≤ 0`: threshold = base. Being ahead never raises it.
- Else `behind = remaining − R × sessionsLeft`; threshold = `max(floor, base − 2.5 × ceil(behind / sessionsLeft))`.
- When threshold < base: write it on the cycle and in the report ("Score line lowered from 55 to 52.5: 15 trades still needed in 3 sessions"). At the floor: "at the floor; a shortfall is accepted" (8.2: quality beats quantity).
- Why 55 / 45: 55 needs a notable, somewhat surprising event from a decent source (S04 passes, S03 is exactly on the line and fails); 45 still excludes minor news from Tier 3 sources with little surprise (S07 fails at 55 and only passes at the floor). The 10-point band caps how far pace can push quality: "slightly" in 8.2. Certainty: low.

### 8.4 Shortlist order
1. Compute `movePct` for every scored ticker first (one batched latest-price call and one batched daily-bar call; section 9).
2. Drop score ≤ threshold; save each drop as a skipped candidate (`rule_id = 'quant_score'`, detail: score and threshold).
3. Priority tickers (D8) first, then score high to low, then materiality high to low, then ticker A to Z. Deep-check the first 15 (architecture 14.3). Priority tickers still need score > threshold (8.2 "needs both").

### 8.5 Worked examples (base 55, floor 45)

| ID | Inputs (mat, sur, confirmed, novelty, pricedIn, trust, movePct) | Score | Result at 55 |
|---|---|---|---|
| S01 | 5, 5, yes, new, low, 0.90, 0.00 | 30 + 25 + 20 + 10 + 5 + 10 = **100.00** | pass |
| S02 | 4, 3, yes, new, low, 0.90, 1.20 | 22.5 + 12.5 + 20 + 10 + 5 + 8 = **78.00** | pass |
| S03 | 3, 3, yes, follow_up, medium, 0.75, null | 15 + 12.5 + 15 + 5 + 2.5 + 5 = **55.00** | **fail** (equal is not above) |
| S04 | as S03, movePct 0.00 | **60.00** | pass |
| S05 | 3, 3, **no**, new, low, 0.90, 0.00 | **0** | fail (rumour) |
| S06 | 5, 5, yes, **repeat**, low, 0.90, 0.00 | **0** | fail (repeat) |
| S07 | 3, 2, yes, new, medium, 0.55, 2.40 | 15 + 6.25 + 8.3333 + 10 + 2.5 + 6 = **48.08** | fail; passes only when the line is at the floor 45 |
| S08 | 5, 4, yes, new, low, 0.29, −1.00 | 30 + 18.75 + **0** + 10 + 5 + 10 (a fall scores full room) = **73.75** | passes the score, then stopped by evidence (`source_trust`, below 0.30) |
| S09 | 4, 4, yes, new, high, 0.95, 6.50 | 22.5 + 18.75 + 20 (capped) + 10 + 0 + **0** = **71.25** | pass the score, stopped by the priced-in check when 6.50 ≥ its threshold |
| S10 | 2, 3, yes, new, low, 0.60, 4.20 | 7.5 + 12.5 + 10 + 10 + 5 + 3 = **48.00** | fail |

| ID | completed, open, sessionsLeft | remaining, behind | Threshold |
|---|---|---|---|
| P01 | 0, 0, 5 (14 Dec) | 20, 0 | **55** |
| P02 | 2, 6, 3 | 12, 0 → on pace | **55** |
| P03 | 1, 4, 3 | 15, 3 → ceil(1) = 1 | **52.5** (logged) |
| P04 | 0, 4, 3 | 16, 4 → ceil(1.33) = 2 | **50** (logged) |
| P05 | 3, 2, 2 | 15, 7 → ceil(3.5) = 4 | 55 − 10 = **45** (at floor, logged) |
| P06 | 4, 2, 1 (18 Dec) | 14, 10 → 10 | 55 − 25 → clamped **45** |
| P07 | 18, 4, 1 | 0 | **55** |
| P08 | 10, 5, 3 (ahead) | 5, −7 | **55** (never raised) |
| P09 | any, sessionsLeft 0 (after 18 Dec, D9) | | **55** |
| P10 | floor raised to 60 by Karthik, 0, 0, 5 | | base max(55, 60) = **60** |

## 9. "Already priced in" (spec 8.1, 9.6)

### 9.1 Move since the news
- News time `t` = the event's published time (after the accepted-time adjustment already in `evidence.ts`).
- Reference price `ref` = the official close (SIP daily bar) of the **last regular session that ended at or before `t`**. News during a session on day d uses the close of the session before d (the whole day's move counts; we have daily bars, not minute bars). Weekend and holiday news uses the last close before it.
- Current price `now` = latest trade (IEX) at shortlist time.
- `movePct = (now − ref) / ref × 100`, from cents. Stored rounded to 2 decimals; **compared exactly**: priced in when `|now_c − ref_c| × 1000 ≥ thr_tenths × ref_c`.
- `ref` or `now` missing → `movePct = null` → flag `priced_in_unknown`, tier capped at B (spec 9.6, already in `evidence.ts`), score part "room left" = 0.5.

### 9.2 Threshold (scaled to the stock's normal daily swing)
- `σ` = sample standard deviation (n − 1) of the 20 daily close-to-close % returns ending at the `ref` session (21 closes up to and including `ref`; the news day is therefore not in it).
- `thr = clamp(round_half_up_1dp(2 × σ), 3.0, 6.0)` percent. Fewer than 21 closes (new listing) → `thr = 3.0`.
- Either direction counts (`evidence.ts` uses `abs`, correct): a rise ≥ thr means "already priced in"; a fall ≥ thr after bullish news means "the market disagrees with the news". Both stop the candidate; the reason text should say which (ai-engineer wording).
- Why: a fixed line is wrong for both a utility (2% is a big day) and a biotech (5% is an ordinary day). 2σ is the usual "unusual move" line. Floor 3.0 equals the chase limit (12). Cap 6.0 equals the take-profit: once the move equals the target, the expected remaining move is small. Certainty: medium on the shape, low on the exact 2.
- **Second guard at the open.** At `decide` (07:30 New York) the latest IEX price may still be yesterday's close for overnight news (not verified whether IEX prints pre-market trades). The opening gap is caught by check 12 (no buy if the price is more than 3% above the decision price). Worst total move allowed from `ref`: `(1 + thr)(1.03) − 1`, at most 9.18%. Accepted; noted as a limit.

### 9.3 Worked examples

| ID | Case | Result |
|---|---|---|
| PI01 | News Mon 22:10 UTC (after close). ref = Mon close 50.00; now 51.40; σ 1.00 → 2.0 → thr **3.0** | move 2.80% → not priced in; room part 10 × (1 − 2.8/6) = 5.33 |
| PI02 | as PI01, now 51.50 | 150 × 1000 = 150,000 ≥ 30 × 5,000 = 150,000 → **priced in** (equal counts) |
| PI03 | σ 2.20 → thr **4.4**; ref 120.00; now 125.27 / 125.28 | 4.3917% → not / 4.40% → **priced in** |
| PI04 | σ 4.00 → 8.0 → clamp **6.0**; ref 30.00; now 31.79 / 31.80 | 5.9667% → not / 6.00% → **priced in** |
| PI05 | thr 3.0; ref 80.00; now 77.60 | −3.00% → **stopped** ("market moved against the news") |
| PI06 | News Tue 15:40 UTC (during Tue session) | ref = **Mon** close, not Tue's |
| PI07 | News Sat; Mon 14 Dec shortlist | ref = Fri 11 Dec close |
| PI08 | 15 daily closes only (new listing) | thr **3.0** |
| PI09 | σ 1.74 → 3.48 | thr **3.5** (half up to 1 decimal) |
| PI10 | latest price unavailable | `movePct` null → `priced_in_unknown`, tier ≤ B, room part 5 |

## 10. Daily-loss base equity B (spec 4.5, 7.5 item 5; refines section 4)

- **B = `equity` of the `postclose` snapshot whose `trading_date` is the trading session immediately before today** (Alpaca calendar). B is fixed for the whole day; it never moves up with intraday gains (the drawdown halt covers peaks).
- **Fallback 1 (recommended, needs one optional field):** that snapshot is missing → Alpaca account `last_equity` ("Equity as of previous trading day at 16:00:00 ET", verified 13 Dec 2026 in https://docs.alpaca.markets/us/reference/getaccount-1 ; architecture 14.1 says the Account type has no `last_equity`: the field exists at Alpaca, the adapter just does not map it yet). Admin alert "daily-loss base from fallback".
- **Fallback 2 (first day, or no fallback 1):** the earliest snapshot with today's `trading_date`. If none exists, the first job that needs B takes an `open` snapshot **before any order** and uses it. B is therefore never null on a trading day once a job runs. An older `postclose` (two sessions back) is never used: it would hide or invent a whole day's move.
- **Deposits, withdrawals, account resets.** Not expected (paper account; whether paper accepts transfers is not verified). The system does not detect them. A withdrawal makes a false halt (safe side); a deposit would hide a loss (unsafe side). Runbook rule: no transfer or reset during the pilot; if one happens, a person records the amount and resets base and peak with the brake reset script. Then `B_adj = B + net external flow today`.
- Rule: `halt when (B − E) × 10000 ≥ 200 × B` (cents; 2%).

| ID | Case | B | Result |
|---|---|---|---|
| B01 | Tue; Mon postclose 100,250.00; Tue 15:00 E 98,245.00 | 100,250.00 | 2,005 / 100,250 = **2.00% → halt** |
| B02 | Mon 14 Dec; last session Fri 11 Dec postclose 99,800.00 | 99,800.00 (weekend skipped) | as usual |
| B03 | very first day, no earlier snapshot; `open` snapshot 14:31 UTC E 100,000.00 before any order | 100,000.00 | |
| B04 | Tue; Mon postclose failed; Fri postclose exists; Alpaca `last_equity` 101,000.00 | 101,000.00 (never Fri's) + alert | without fallback 1: Tue's first snapshot |
| B05 | B 100,000; 15:00 E 101,500; 18:00 E 98,100 | 100,000 (not 101,500) | 1.90% → **no halt** (3.35% below the intraday high is not a daily loss) |
| B06 | hypothetical 10,000 deposit at 16:00 UTC; E 108,500 | 100,000 → B_adj 110,000 once recorded | unadjusted: a "gain", loss hidden; adjusted: 1.36%, no halt |
| B07 | hypothetical 5,000 withdrawal; E 95,000 | 100,000 → B_adj 95,000 | unadjusted 5% → false halt (safe side) until recorded or next day |
| B08 | rehearsal Mon 14 Dec with `DRY_RUN=true`; postclose snapshot 100,000.00 | Tue B = 100,000.00 | rehearsal snapshots count (same account) |

## 11. Learning step (spec 9.5; `trustStep`, `learnFromClosedTrades`)

### 11.1 Inputs
- `tradePct` = gross price return of the trade, `(exit avg fill − entry avg fill) / entry avg fill × 100`, in hundredths (`tp_c = round(tradePct × 100)`). Estimated costs are left out: they are the same small amount for every source and would only add noise.
- `spyPct` = SPY over the same holding days: `(SPY official close on the exit-fill date − SPY official open on the entry-fill date) / that open × 100`, in hundredths, from SIP daily bars. Entries are within 2 h of the open, so the open is a fair start. A stop filled mid-day is compared with the full day (known approximation). **Not verified:** whether the SIP daily bar is final at 21:15 UTC with the adapter's 20-minute lag (VERIFIED_FACTS 55). If the exit-date close is not final, `spyPct = null` is **not** used; the trade waits (`learned_at` null) and is learned at the next `postclose`. Recommendation to the Build Lead: read the latest SPY trade after 21:00 UTC as the close instead, so learning is not a day late.
- `spyPct = null` only when SPY data is missing for good: then the market part is 0 and the history reason says "no SPY data".
- Beta is taken as 1 (no per-stock beta: 20 days of data is too noisy). Known limit: a sector-wide fall still counts against the source.

### 11.2 Formula (integer basis points)
```
if tp_c == 0: no change (credited, not a win)
target = 10000 if tp_c > 0 else 0                       # win or loss by the trade's own result (9.5 item 3)
x      = tp_c − (spy_c or 0)                           # excess over SPY, hundredths
m      = max(0, x) if tp_c > 0 else max(0, −x)          # only the part of the result the market does not explain
w2     = 2 for primary (weight 1.0), 1 for supporting (weight 0.5)
delta  = round_half_away_from_zero(15 × w2 × min(400, m) × (target − old_bp) / 80000)
new_bp = clamp(old_bp + delta, 1000, 9500)
```
This is spec 9.5 exactly: `0.15 × weight × s × (target − old)` with the move scale `s = min(1, m / 4%)`. The cap at 4% equals the stop width: a stop-sized excess move counts fully, a 0.4% move counts a tenth ("small noise moves count less"). A loss that beat a falling market (m = 0) does not count against the source; a win that lagged a rising market earns nothing ("a bad day is not a bad source").

### 11.3 Which sources, which trades, which order
- Sources credited: the primary event's source (weight 1.0) and each supporting event's source (0.5), deduplicated by source id, keeping the higher weight. Ignored sources (below 0.15) are never linked to trades, so they are never credited.
- Exit codes `rule_change` and `halt` (Karthik's decision, not the news): `learned_at` is set, a history row with old = new and reason "not credited: exit caused by a rule change" is written, `n_credited` unchanged. All other exits are credited (including `cap_protection`, a gap-up the news caused, and `pilot_end`, a real if shortened result).
- Order: closed trades by exit-fill time, then trade id. Each step uses the trust left by the previous one. One transaction per trade; the unique (`source_id`, `trade_id`) index makes a re-run a no-op.
- Counters: `n_credited += 1` for every credited trade (also when the step is 0); `n_wins += 1` when `tp_c > 0`.
- **Minimum sample:** none for updating (9.5 requires visible change in one week; the 0.15 factor and bounds are the protection). `n_credited < 5` → shown as "early estimate" on the dashboard and in the report.

### 11.4 How it reaches the next day, and what it can never touch
The next `decide` reads `sources.current_trust`, which changes four things only: (1) the trust part of the quant score (section 8.2), (2) the size scale `min(1, trust / 0.80)` (section 2, can only shrink a tier size or restore it, never exceed it), (3) eligibility: below 0.30 not primary, below 0.15 ignored (9.5 item 5), (4) `source_trust` in Prompt B's input (already passed). `trust_used` is stored on each trade. Learning never writes `rule_versions`, never changes L, the trigger, the new-buy cap, tier percentages, stop, target, halts or any 4.6 ceiling. No prompt change is needed.

### 11.5 Worked examples

| ID | old, weight, tradePct, spyPct | m, s | New trust |
|---|---|---|---|
| L01 | 0.90, 1.0, +5.00, +1.00 | 4.00, 1 | 9000 + 150 = **0.9150** |
| L02 | 0.90, 1.0, −4.00 (stop), +0.50 | 4.50 → 4, 1 | 9000 − 1350 = **0.7650** |
| L03 | 0.90, 1.0, −3.00, −2.00 | 1.00, 0.25 | −337.5 → −338 (tie, away from zero) → **0.8662** |
| L04 | 0.90, 1.0, −1.00, −2.00 (loss, beat the market) | 0 | **0.9000** unchanged; credited, not a win |
| L05 | 0.90, 1.0, +1.00, +3.00 (win, lagged the market) | 0 | **0.9000** unchanged; credited, a win |
| L06 | 0.75, 0.5, +6.00, 0.00 | 4 (capped) | +187.5 → +188 → **0.7688** |
| L07 | 0.9450, 1.0, +8.00, 0.00 | 4 | 9450 + 83 = 9533 → clamp **0.9500** |
| L08 | 0.11, 1.0, −5.00, 0.00 | 4 | 1100 − 165 = 935 → clamp **0.1000** |
| L09 | 0.90, 1.0, −2.00, null (no SPY, for good) | 2.00 | −675 → **0.8325**, reason "no SPY data" |
| L10 | 0.90, 1.0, 0.00, +1.00 | | **0.9000**, credited, not a win |
| L11 | 0.80, 1.0, −1.37, +0.41 | 1.78 | −534 → **0.7466** |
| L12 | 0.70, 0.5, −2.50, −1.00 | 1.50 | −196.875 → −197 → **0.6803** |
| L13 | 0.32, 1.0, −4.50, 0.00 | 4 | 3200 − 480 = **0.2720** → next day not primary (`source_trust_low`) |
| L14 | Tier 3 at 0.55, five primary stop-outs (−4.20 vs SPY +0.10) | each s = 1 | 0.4675, 0.3974, 0.3378, **0.2871**, 0.2440: after the 4th it can no longer be primary |
| L15 | exit `rule_change`, any result | | unchanged, history row "not credited", `n_credited` unchanged |

Next-day effect of L02 (H10 visible): size scale 0.7650 / 0.80 = 0.95625, tier A 8% → **7.65%**; at E 100,000.00 and price 50.00 → $7,650 → **153 shares** instead of 160. Trust part of the score: 20 × (7650 − 3000) / 6000 = **15.50** instead of 20.

Stress: one source with ten full primary losses in one day goes 0.90 → about 0.18 (0.90 × 0.85¹⁰): still above the 0.15 ignore line, but no longer primary. That is strong evidence, but if all ten fell with one sector the beta-1 adjustment does not remove it. Accepted for a 5-day pilot; certainty low.

## 12. Open points for the Build Lead (not spec conflicts; no question for Yashvi needed)
1. Rule v1 `min_quality_score` is `null`; it must become 45 (new rule version or seed fix before go-live). Owner: backend-engineer.
2. `last_equity` exists in Alpaca's account reply (verified 13 Dec 2026, link in section 10). Add it to `docs/VERIFIED_FACTS.md` and correct architecture 14.1; mapping it is optional (fallback 1).
3. SPY close for learning at 21:15 UTC: not verified that the SIP daily bar is final then. Recommendation in 11.1.
4. `evidence.ts` stop reason should name the direction of the move (section 9.2). Owner: ai-engineer.

## Note on in-session rounds, AI calls and the order cap (17 Dec 2026)
- Each in-session round has its own per-run AI call cap. The daily and total dollar budgets are counted in the database across all rounds, so they remain the real limit.
- Order cap: with rounds, a position can be stopped out and a new one bought the same day. Orders per ticker are at most one buy, one stop and one sell, and open positions are capped at 10, so even 30 buys in a day is about 90 orders. `MAX_ORDERS_PER_DAY` stays at 100 and, when reached, stops only new buys.

## Note on blocked news pages (approved 17 Dec 2026)

Spec 9.7 stops a link check at once when a site refuses our visit. From the online server, the wire sites (PR Newswire, Business Wire) answer HTTP 403, which rejected every candidate on 17 Dec. With Yashvi's approval, after a plain HTTP 403 only, the check reads the same public page through Exa (a page-reading service). It is never used after a robots.txt refusal, login wall, CAPTCHA or 404, and the page must still open and name the company. At most 20 Exa reads per run.

A later in-session round also re-checks earlier same-day candidates whose link failed only for a temporary reason (HTTP 403, 429, 5xx, timeout). A page that did not name the company, a robots refusal, a login wall or a 404 is never retried. The same checks and risk rules apply. (Added 18 Dec 2026 at Yashvi's request.)

## Note on the window and the 2-day hold (approved 18 Dec 2026)

The pilot window moved to 17 to 23 Dec 2026 (the submission date moved). `max_hold_trading_days` is now 2 (rule version created by `npm run db:hold`): stricter than the 3-day rule H3, it frees position slots sooner so more trades can complete. `PILOT_END_DATE` is 2026-12-23 with `CLOSE_ALL_AT_PILOT_END=true`. Reason: a dry run of the real AI on 17 Dec candidates gave about 5 buys a day; with 10 open positions the slots, not the news, limited the count.

## Note on reading SEC 8-K filings (approved 19 Dec 2026)

The SEC daily index only says "Form 8-K filed", so no filing could become an event. The collect stage now reads each filing page on sec.gov (declared User-Agent, one request at a time with a short pause): item codes, accepted time and, for items 1.01, 2.01, 2.02, 7.01 and 8.01, the press release or filing text. Code drops, without an AI call, filings accepted before the previous close and filings with only routine items. The AI, score line, link check and risk rules are unchanged. The SEC source now returns up to 400 filings per run because the daily index is in company-name order.
