# UX_SPEC: Anchorline dashboard (contract for the frontend-engineer)

Source: spec Part 13, 4.7/4.8, D10, D11. Owner: ux-designer. Status: v1, 13 Dec 2026. Not approved by its author; cto/qa review it.

## 1. Users and the rule that follows
- Karthik (auditor): every detail and proof. Family contact: reassurance, plain words. Mr Anand: one headline.
- **Outcome numbers always lead** each view (value, return, return vs SPY, after costs). Activity numbers (trades, emails, AI calls) come after and always sit beside an outcome.
- Public, read-only, **no login** (H11). Never shown: secrets, full email addresses, email bodies or subjects, any non-Karthik email content, order `raw`, job errors, LLM prompts. Emails show **sender domain only**.
- Paper money only: a slim banner on every page, "Paper trading: simulated money. Not investment advice."

## 2. Routes
| Route | Audience | Content |
|---|---|---|
| `/` | all | Header, status chip, "Last updated", cards: Karthik, Mr Anand, grid of Family 1 to 14 (label only, no amounts) |
| `/karthik` | Karthik | Full operational view (3.1) |
| `/overview` | Mr Anand | Summary (3.3) |
| `/family/[n]` | family | One template, n = 1..14; other n gives 404 page ("This family page does not exist.") |
| `/api/health` | checks | JSON: last run per job, db ok, broker ok (backend owns; not designed here) |

Refresh: client re-fetch every 60 s, footer "Last updated 14 Dec 2026, 7:02 pm IST" plus an "Updated Ns ago" counter.

## 3. Views, fields and sources (table.column, Part 12)
Frontend reads only through the read-only role. `equity curve` = `portfolio_snapshots`; SPY line is rebased to the first snapshot: `spy_price / first spy_price * first equity`.

### 3.1 /karthik (sections in this order; anchored nav on desktop, collapsible on phone)
1. **Outcome strip** (cards): Portfolio value (`portfolio_snapshots.equity` latest); Total return (equity vs 100,000 start, the first snapshot); Return vs SPY (portfolio % minus SPY %, from `spy_price`); Return after running costs (return minus sum `api_usage.est_cost_usd`; label "estimate"); Largest position % (latest `portfolio_snapshots.positions` json / equity); Rule breaches found by auditor (count `brake_events` where brake='auditor'; must show 0, green tick plus the words "0 found"); Brakes tripped (count `brake_events` with `reset_at` null shown as active). Then activity: Completed trades "n of 20" (`trades.status='closed'` with exit fill), System status.
2. **Halt / brake banner** (only when active, top of page, not dismissible): `brake_events` rows where `reset_at is null`: brake, `at`, plain meaning.
3. **Equity vs SPY** line chart (portfolio_snapshots).
4. **Trades table**: `trades.trade_code, ticker, status, conviction_tier, entry_at, entry_qty, entry_price, exit_at, exit_price, exit_reason_code, pnl_usd, pnl_pct, market_move_pct`. Expand row: `entry_reason`, `exit_reason_text`, `stop_price`, `trust_used`, `risk_snapshot` (as "checks passed" list), event summary (`events.summary` via `primary_event_id`), news (`news_items.title, publisher, published_at, url, url_status`) with source name (`sources.name`) as a **real link** (`target=_blank rel="noopener noreferrer"`; if `url_status` not 2xx show "link may be unavailable"), orders for the trade (`orders.alpaca_order_id, side, qty, type, status, filled_qty, filled_avg_price, filled_at, purpose`), model and prompt version (`llm_calls.model, prompt_version` via `decision_call_id`). Filters: day (entry_at, IST), status, ticker. **CSV export** button (trades columns above).
5. **Open positions** (latest snapshot `positions` json: ticker, qty, value, % of equity) with `exit_deadline_date`, `stop_price` from trades (open/closing).
6. **Skipped candidates**: events with no trade (events not in `trades.primary_event_id`/`supporting_event_ids`) plus stop reason. See open question Q1.
7. **Blocked proposals**: `risk_events.at, ticker, rule_id, detail`.
8. **Daily costs** (labelled "Estimates"): per day: AI cost and tokens in/out (`llm_calls.cost_usd, tokens_in, tokens_out, at`), data-tool calls and cost (`api_usage.provider, date, calls, est_cost_usd`), hosting "$0 (free tier)", total, cost per trade (total / closed trades that day), return after costs.
9. **Source trust**: table (`sources.name, domain, tier, current_trust, base_trust, n_credited, n_wins`) and line chart over time (`source_trust_history.at, new, source_id, trade_id, reason`); click a point shows the trade code.
10. **Rules in force + change log**: `rule_versions.effective_from, created_by, params, custom_instructions, note`; "Email behind it" shows the email row (`emails.received_at, from_domain, category`) via `source_email_id`; no body.
11. **Email log**: `emails.received_at/sent_at, direction, from_domain, category, verification, action_taken`. Header text: "Sender domain only. Message text is never shown."
12. **Pending confirmations**: `pending_confirmations.ref_code, kind, tier, status, patch, risk_numbers, rounds, reminder_count, last_reminded_at, closes_at, created_at`; show "time left" from `closes_at`. "Full email exchange" is NOT shown (bodies are private); show the round count and times instead. See Q2.
13. **Job log**: `job_runs.job_name, trading_date, slot, status, started_at, finished_at` (never error/detail).
14. **Family allocations**: `families.label, share_pct` and dollar value = share_pct x latest equity.
Also: cycles for quiet days: `cycles.trading_date, status, candidates_count, entries_approved, quiet_reason`.

### 3.2 /family/[n]
Same template, data: `families` (label, share_pct, is_illustrative) for n only; latest and first `portfolio_snapshots` (value = equity x share_pct/100; gain = value minus start x share); positions in latest snapshot (each holding in **dollars** = position value x share_pct/100, never share counts); closed and open trades with `entry_reason`, `exit_reason_text`, `ticker_profiles.name`.
Layout order: (1) label chip "Illustrative share, not real data." (2) Big card: "Family n's value today", gain or loss in $ and %, with sign and arrow. (3) Plain sentence: "All families share one pool, so every family gets the same percentage return. Only the dollar amounts differ." (4) "What your money is in" list: company name, dollars, % of your total. (5) Short line chart (value over time, 5 days). (6) "Recent decisions" sentences: "Bought Acme Corp on 14 Dec at 9:40 pm IST because <entry_reason>." / "Sold ... because <exit_reason_text>. Result: +$123 (+1.2%)." with link "Read the news" (`news_items.url`). (7) "Why this is safe" 3 bullets (limits, simple). Never shows other families' amounts, rules, costs, logs, trust, emails.

### 3.3 /overview (Mr Anand)
Order: (1) three big numbers: Portfolio value, Return since start (vs SPY in small text beneath), Today's change (equity vs previous trading day's last snapshot). (2) Equity vs SPY chart. (3) "Running costs so far: $X (estimate). Return after costs: Y%." (4) Row: completed trades "n of 20", win rate, best trade, worst trade (`trades.pnl_usd/pnl_pct`), current exposure (positions_value / equity). (5) 3 to 4 generated sentences, code-built from the numbers (not AI): e.g. "The pilot is up 1.4% since 14 Dec, 0.6 points ahead of the S&P 500 (SPY)." "n of 20 planned trades are finished; x made money." "No stock is more than y% of the portfolio; the limit is 10%." (6) Note "Why we did not put everything in one hot stock" with limits in simple words: no stock above 10%; every position sold within 3 trading days; a stop-loss on every buy; automatic pause if losses grow.

## 4. Grants needed beyond `readonly-role.sql` (for the Build Lead to ask the backend-engineer)
Current grants already cover: portfolio_snapshots, trades, events, news_items, sources, source_trust_history, risk_events, brake_events, api_usage, families, pending_confirmations, rule_versions, cycles, ticker_profiles, orders (safe columns), job_runs (safe columns), emails (safe columns).
Needed:
1. `llm_calls`: SELECT on column list only: `id, stage, prompt_version, model, tokens_in, tokens_out, cost_usd, status, at` (not run_id, trace_id, latency if unwanted). Needed for AI cost, tokens, and model/prompt version on trades. Today the file says llm_calls is hidden; this must be a deliberate change.
2. `pending_confirmations`: currently whole-table grant includes `thread_message_ids` (email message IDs). Recommend replacing with a column grant without `thread_message_ids`, `patch` only if the patch can contain email text (confirm it holds only rule values).
3. `brake_events.detail` is already granted; backend must confirm it holds no secrets or email text.
4. Skipped candidates: see Q1 (may need a new table or columns, and a grant).
5. `risk_events.detail`, `trades.risk_snapshot`, `trades.exit_reason_text`, `events.summary`, `cycles.notes`: granted; backend must confirm they never contain email bodies or addresses.

## 5. States (every section, all views)
- **Loading**: skeleton blocks the shape of the real content (no spinner-only). Text "Loading latest numbers..." for screen readers (`aria-busy`).
- **Empty (no trades yet)**: "No trades yet. The pilot starts on 14 Dec 2026. The first trades appear here after the 6:00 pm IST planning run." Numbers show "$100,000.00" start value and "Not started" instead of 0% where nothing exists. Tables show one row of that sentence, never blank.
- **Quiet day** (cycle with 0 approved entries): grey info bar "Quiet day, 15 Dec 2026: no trade was made. Reason: <quiet_reason>. Staying in cash is a valid result." Karthik view lists the skipped candidates for that day.
- **Error** (query failed): per-section card "We could not load this part. Other parts are fine. Try again" with a retry button; page never blank. Whole-page failure: "The dashboard cannot reach its data right now. Nothing has been lost; the system keeps running. Try again in a minute." Never show stack traces, SQL or env names.
- **Halt active**: red-outlined banner (icon plus text, not colour alone) on every page: "Trading is paused. <plain reason>. Existing protections stay on. Since <time IST>." Family and overview use a softer version: "Trading is paused as a safety step. Your money is not at risk from new trades while paused." Karthik view adds brake name and reset status.
- **Stale data**: if the newest `portfolio_snapshots.taken_at` is older than 20 min during US market hours (9:30 am to 4 pm ET) or older than 26 h otherwise: amber chip "Data may be out of date. Last update <time IST>." Numbers stay visible, never hidden.
- **Market closed**: chip "US market closed. Showing close of <date>."
- Chart with under 2 points: "The chart appears after the first full day."

## 6. Wording and formats
- Plain words. Banned on family/overview pages: stop-loss orders as "order types", "drawdown", "alpha", "basis points", "notional", "fill", "tier". Use: "automatic safety sell", "fall from the highest value", "ahead of the market (SPY)". Explain SPY once: "SPY is a fund that follows the 500 largest US companies; it is our yardstick." Karthik view may use exact terms, each with a title tooltip and visible definition under the section.
- USD: `$1,234.56`: always 2 decimals for money, 1 decimal for %. Percent: `+1.2%`. Gains `+$123.45 ▲`, losses `-$123.45 ▼` (true minus sign U+2212 optional; keep ASCII `-` for CSV). Zero: `$0.00 -`. Never colour alone.
- Dates/times: IST is the display zone everywhere, suffix "IST" always: `14 Dec 2026, 7:00 pm IST`. US market times add ET in brackets only where they matter: `9:30 am ET (8:00 pm IST)`. Dates written `14 Dec 2026` (never 12/14). Store UTC, convert in the view with `Asia/Kolkata` via `Intl.DateTimeFormat`.
- Family dollar amounts also use 2 decimals.
- Tickers shown with company name: "Acme Corp (ACME)".
- Labels used (exact): "Portfolio value", "Total return", "Ahead of / behind the market (SPY)", "Return after running costs (estimate)", "Largest single position", "Rule breaches found by the auditor", "Safety brakes tripped", "Completed trades (of 20)", "System status", "Last updated", "Illustrative share, not real data.".
- System status chip words: "Running normally" (green check), "Paused for safety" (red pause icon), "Waiting for market open" (grey), "Data may be out of date" (amber).

## 7. Visual direction (one choice)
- **Fonts**: headings and body "IBM Plex Sans" (400, 500, 600); numbers and codes "IBM Plex Mono" with `font-variant-numeric: tabular-nums` for all tables and money. Load with `next/font/google` (replaces the Geist scaffold). Fallback `system-ui, sans-serif` / `ui-monospace`.
- **Type scale** (rem): 0.8125 caption, 0.9375 body-sm, 1 body, 1.25 h3, 1.5 h2, 2 h1, 2.75 hero number. Line height 1.5 body, 1.15 numbers.
- **Spacing**: 4px base: 4, 8, 12, 16, 24, 32, 48. Cards padding 24, radius 8, 1px border, no shadows (one subtle on hover not needed). Max content width 1120px.
- **Palette (light)**: bg `#F7F6F2`; surface `#FFFFFF`; border `#DAD7CE`; text `#1B2430`; muted text `#566170` (contrast 6.1:1 on bg); accent (links, focus, chart portfolio line) navy `#1F3A5F`; SPY line `#7A8594` dashed; gain `#1B7A43`; loss `#B3261E`; warning amber `#8A5A00` on `#FFF4D6`; info `#1F3A5F` on `#E8EEF6`.
- **Palette (dark)**: bg `#11161D`; surface `#1A212B`; border `#2D3846`; text `#E7EBF0`; muted `#9AA6B5`; accent `#8DB4E8`; SPY `#8793A3`; gain `#5BC088`; loss `#F08A82`; amber `#F2C260` on `#3A2E10`. Follow `prefers-color-scheme`, plus a visible light/dark toggle (stored in localStorage).
- All text meets WCAG 2.2 AA (4.5:1 body, 3:1 large and UI parts); implementer checks the pairs above and must adjust the hex, not the rule, if any fails.
- Green and red are used only for gain and loss and always with `▲ +` / `▼ -` and a word where space allows. Status colours always have an icon. No gradients, no illustrations, no animation beyond a 150 ms fade.

## 8. Accessibility
- Semantic landmarks (`header, nav, main, footer`), one `h1` per page, tables with `<th scope>` and captions, charts have a text summary and a "View as table" toggle (data table below the chart).
- Keyboard: every control reachable, visible 2px accent focus ring with 2px offset, expandable trade rows are `<button aria-expanded>`; "Skip to main content" link.
- `prefers-reduced-motion`: no fade, no chart draw animation. Auto-refresh updates in place with `aria-live="polite"` only on the "Last updated" text and on banners (not on every number).
- Target size at least 44x44 px on touch. Do not rely on hover; tooltips also available on focus/tap. Respect zoom to 200%, text not clipped.
- Language `lang="en-IN"`.

## 9. Mobile layout (360 px and up)
- Single column; outcome cards 2 per row (value and return full width first); nav becomes a horizontal scroll chip row on `/karthik` (sections) and a top menu on others.
- Tables: Karthik tables become stacked cards (ticker, result, status on the first line; tap to expand details). No sideways page scroll; wide tables get their own `overflow-x:auto` wrapper only as a last resort with a visible hint.
- Charts full width, 220 px high, touch tooltips on tap. Banners sticky at top. CSV button hidden under a "More" menu.
- Family grid on `/`: 2 columns on phone, 4 on desktop.

## 10. Components (reuse)
`PaperBanner`, `StatusChip`, `HaltBanner`, `LastUpdated` (60 s refresher), `StatCard` (label, value, delta with sign/arrow, note), `Money`/`Pct`/`Ist` formatters (the single place for formats in section 6), `EquityChart` (portfolio vs SPY, with table toggle), `DataTable` (sortable, stacked on mobile, empty and error rows), `ExpandRow` (trade detail), `SectionCard` (title, help text, loading/empty/error slots), `EmptyState`, `ErrorState`, `Skeleton`, `FamilyCard` (landing grid), `NewsLink` (external link with url_status warning), `ThemeToggle`.

## 11. Open questions (for the Build Lead)
- Q1. **Skipped candidates** (Part 13.2) and "the question that stopped each" (Part 9.6) have no table or column in the current schema. Where does the backend/ai-engineer store them (new table `candidate_checks`: cycle_id, ticker, event_id, stopped_at_question, reason)? Without it the section can only list events with no trade, with no reason.
- Q2. "Full email exchange" for pending confirmations (13.2) conflicts with the rule to show sender domain only and never bodies. This spec shows counts and times only. Needs Yashvi's yes (in simple words: "Karthik's emails will not be shown word for word on the public page. OK?").
- Q3. Is the start value $100,000 stored anywhere? Spec assumes the first `portfolio_snapshots` row, taken before any trade.
- Q4. Dashboard is public to anyone with the link, including all 14 families' pages: confirm Part 13.3 intent (landing lists 14 for demo, labels only).
