# Architecture: Anchorline Capital pilot

Owner: cto-architect. Status: **draft for Steps 1 and 2 (11 Dec 2026); Step 2 interfaces written as code (12 Dec 2026); updated to the built code and decisions A to D, Step 3 interface freeze added (section 13) (13 Dec 2026)**. The source of truth is `ANCHORLINE_BUILD_SPEC.md`. Where this document proposes something the spec does not settle, it says **PROPOSAL** and names who must approve it.

Core principles (spec Part 17.4, agent 2):
1. The AI proposes, code decides. The AI returns JSON only. It has no tools, cannot place orders and cannot send email.
2. Alpaca is the source of truth for cash, positions, orders and fills. The database mirrors it.
3. Every job is idempotent and safe to repeat.
4. Exits never depend on the AI.
5. Simple beats clever. Every loop has a cap decided before it is built (section 7).

---

## 1. Components map (spec Part 4.8)

### 1.1 The whole system in one picture

```
 cron-job.org (prod)  /  dev-scheduler or `npm run job` (local)  /  sim harness + FakeClock (tests)
        |  POST /api/jobs/<name>  (Bearer CRON_SECRET)
        v
 +------------------- Job runner (src/lib/jobs) --------------------+
 | auth -> claim job_runs row (unique name+date+slot) -> 202 reply   |
 | after(): take lease -> reconcile with Alpaca -> job body -> done  |
 +-------------------------------------------------------------------+
        |               |                 |                 |
        v               v                 v                 v
  NewsSource[]      LlmClient          Mailer         BrokerAdapter
  (Alpaca news,     (Gemini fast /     (SMTP send,    (AlpacaBroker paper /
   EDGAR, RSS,       smart; spend cap)  IMAP read-only) SimBroker)
   Tavily...)            |                 |                 ^
        |                |                 |                 | placeOrder ONLY via
        v                v                 v                 |
  +----------------- Pipeline (src/lib/pipeline) -------+   +-----------------------+
  | extract -> shortlist -> decide -> compliance ->     |-->| Order gate + breaker  |
  | risk engine (code) -> plan                          |   | (src/lib/safety)      |
  +-----------------------------------------------------+   +-----------------------+
        |                                                          |
        v                                                          v
  Neon Postgres: rule_versions, trades, orders, job_runs, state_transitions, brake_events, ...
        |
        v
  Dashboard (read-only DB user)            Daily report email (numbers from DB, AI writes sentences)
```

### 1.2 The 8 jobs (spec Part 7.2)

| Job | Trigger | Input | Context | Processing (code) | AI | Output |
|---|---|---|---|---|---|---|
| `email-intake` | Every 5 min, every day | New mail headers received after the mailbox setup time | Active rule version, `pending_confirmations`, sender check result | Sender checks; Tier 1/2/3/never by code; apply safe patch as new rule version; reminder and closing timers; report catch-up (section 6.5); start an ad-hoc `monitor` when a rule change makes a held position non-compliant | Prompt D (fast) on verified Karthik mail only. Prompt G or F (smart) on replies to a pending item | `emails` rows, rule versions, confirmation transitions, replies in-thread |
| `decide` | 12:30 UTC, then the stage ratchet (section 6.4) | Alpaca account, positions, inbox, news since the previous close | Rule version, source trust, open trades, priority-watch list | Reconcile; collect; dedupe; evidence checks (9.6); quant score; risk engine sizes and approves or rejects | A (fast) per item; B (smart) once; C (fast) per entry when custom instructions exist | `cycles` row, trades in `planned`, `risk_events` for every block, `quiet_reason` |
| `send-report` | 13:30 UTC (catch-up until 14:25) | Database numbers only | Last report, today's plan, pending items | Build all 9 sections from the DB | E (fast) writes short sentences. Plain template if AI fails or spend cap hit | Sent email, `emails` row |
| `execute` | 14:35 UTC | Saved plan, fresh account and prices | Latest rule version (mid-session changes apply) | Reconcile; exit checks first; sells first; re-check every buy (8.3); all orders through the gate | None | `orders`, trade transitions |
| `monitor` | Every 15 min, 14:45 to 20:45 UTC | Alpaca state; new news for held tickers | Rules, open trades | Reconcile; backup stops; take-profit; cap protection; deadlines; place missing stops; retry failed exits; catch-up of missed jobs; snapshot; production auditor | Prompt A only on new items for held tickers (adverse news; see conflict C6) | Orders, `portfolio_snapshots`, `risk_events`, `brake_events` |
| `sweep` | 20:30 UTC (close minus 30 min, from the calendar) | Trades whose deadline is today | Calendar | Cancel stop, then sell | None | Orders |
| `final-check` | 20:52 UTC (close minus 8 min) | Trades still not closed at deadline | Calendar | Confirm sweep fills; retry; alert | None | Alerts, dashboard warning |
| `postclose` | 21:15 UTC | Fills from Alpaca, SPY price | Closed trades | Final P&L; learning update (9.5); cost tally; snapshot; auditor; wrap-up email after the last pilot day | E (fast) for wrap-up sentences, template fallback | `source_trust_history`, snapshots, cost totals |

### 1.3 Pipeline stages (spec Part 10.1)

| Stage | Trigger | Input | Context | Processing (code) | AI | Output |
|---|---|---|---|---|---|---|
| 1 Extract | `decide` stage `extract` | One cleaned news item (max about 2,000 tokens) | None beyond the item | Wrap in `<news_item>` tags; Zod check; grounding check (tickers in input) | Prompt A, fast | `events` row or dropped item with reason |
| 2 Shortlist | `decide` stage `shortlist` | Events | Trust, prices, volume, asset data | Quant score; link verification (2 fetches); name match; freshness; liquidity | None | Candidate list; skipped candidates saved with the question that stopped them |
| 3 Decide | `decide` stage `plan` | Shortlist, open positions | Rule values, pace | Validate IDs; code inserts URLs | Prompt B, smart, once per cycle | Proposed entries (tier only) and exit reviews |
| 4 Compliance | `decide` stage `plan` | Each proposed entry | Karthik's free-text instructions | Block if not allowed | Prompt C, fast | Allowed or blocked |
| 5 Risk engine | `decide` stage `plan`, again in `execute` | Proposals | Fresh account, rules, pending orders | All 13 checks of 8.3; tier to dollars; whole shares | None | `planned` trades or `risk_events` |
| 6 Report narrative | `send-report` | Numbers from DB | Plan, results | Fill template | Prompt E, fast | Sentences (max 3 per section) |
| 7 Email analysis | `email-intake` | New text only of a verified Karthik email | Flag `from_verified_karthik` | Code tiers each field | Prompt D, fast | Patch, tier, reply |
| 8 Reply reading and judging | `email-intake` | Reply matched to a pending item | Earlier rounds, risk numbers | Code enforces ceilings whatever the judge says | Prompt G (yes/no) or F (challenge), smart | Confirmation transition |

### 1.4 Email flow

```
IMAP (read-only, mail after setup time only)
  |
  v
header-only fetch --> From exactly KARTHIK_SENDER_EMAIL? Reply-To ok? SPF/DKIM/DMARC not failed?
  |  no: store domain + date + code category only. No body, no AI, no reply. Count in report.
  |  yes (verified or weakly_verified)
  v
fetch body (new text only) --> matches a pending item (In-Reply-To/References + ref code)?
  |  yes --> Prompt G (Tier 2, trade request) or Prompt F (Tier 3) --> confirmation transition
  |  no  --> Prompt D --> category
  |            rule_change: split by field -> Tier 1 apply now (new rule_version)
  |                                        -> Tier 2/3 -> pending_confirmations (pending)
  |                                        -> never allowed -> polite refusal
  |            direct_trade_request -> pending (trade_request)
  |            question -> short answer from DB
  v
reply in same thread (max 1 reply per incoming message)
timers each run: reminder every 4 h (max 8), closing email at 36 h -> expired
```

---

## 2. Pipeline, not agent; no framework (spec Part 7.6)

**Decision: a fixed pipeline.** Reasons:
- The order of steps is known before any news arrives (collect, extract, shortlist, decide, review, risk-check, plan). The whole decision tree can be drawn now, which is the definition of a pipeline.
- The AI is used only where judgment on text is needed, and returns JSON. Every action (order, email, rule change) is code. Giving the AI tools would add a path to the broker that the order gate would then have to defend against.
- Each stage is a small function with typed input and output, so it can be tested alone with fixtures.

**Decision: no agent framework (no LangGraph, no CrewAI).** Reasons:
- The state already lives in Neon. Each state machine has one transition function (section 5). A framework would hold a second copy of the state in memory.
- Work is started by jobs and emails, not by a long-running loop. A serverless function lives at most 300 s; a framework's in-memory loop does not fit that.
- The hard part is the rules, which are plain code. A framework adds dependencies, upgrades and an extra place for bugs, with no requirement it serves.

**The challenge protocol (Part 11.3) stays hand-built. Is it hard to test? Honest answer: no, for the logic; yes, partly, for real email.**
- The logic is easy to test. Each turn is one pure step: (pending row, reply text, judge verdict, clock) gives (new state, outgoing email). With `FakeClock` and a scripted `FakeLlmClient`, the boundary cases (rounds 4, 5, 6; reminders at 3 h 59 min, 4 h, 4 h 01 min; closing at 35 h 59 min and 36 h) are ordinary unit tests. The caps sit inside the transition guards, so a test cannot reach round 6.
- The harder part is **real Gmail threading** (whether Karthik's mail client keeps `In-Reply-To` and `References`, and the reference code in the subject). A framework would not help with that. Mitigation: in Step 9 capture a few raw replies from a real mail client as fixtures, and match on the reference code as well as the headers.
- The judge's quality (Prompt F) is not deterministic. That belongs to the prompt evals (Part 10.8), not to the protocol code.

---

## 3. Interfaces and the error standard (spec Part 6.2, 7.7)

Signatures below are contracts. Since 12 Dec 2026 they exist as TypeScript (types only): `src/lib/safety/errors.ts`, `src/lib/broker/types.ts` (with Zod schemas for Alpaca replies), `src/lib/market/types.ts` (Clock, FakeClock, calendar function signatures), `src/lib/news/types.ts`, `src/lib/llm/types.ts`, `src/lib/email/types.ts`, `src/lib/jobs/types.ts`, and `src/lib/jobs/retry.ts` (`withRetry`, policies, timeouts; tested in `tests/unit/retry.test.ts`). Where code and this section differ, the code wins and this section is corrected. Implementations live in the owners' folders (`src/lib/broker/`, `src/lib/news/`, `src/lib/llm/`, `src/lib/email/`, `src/lib/market/`). All responses from outside services are checked with Zod at the boundary; numbers are parsed once there (Alpaca sends strings).

### 3.1 Errors (shared, `src/lib/safety/errors.ts`)

```ts
type RetryClass = 'temporary' | 'permanent' | 'unknown_outcome';
type Service = 'alpaca' | 'gemini' | 'news' | 'fetch' | 'mail' | 'db' | 'config' | 'safety' | 'state';

abstract class AppError extends Error {
  readonly code: string;            // stable, e.g. 'ALPACA_TIMEOUT'
  readonly service: Service;
  readonly retryClass: RetryClass;
  readonly safeDetail?: Record<string, string | number | boolean>; // never secrets, never full addresses
}
class TimeoutError extends AppError          // temporary
class OrderOutcomeUnknownError extends AppError // unknown_outcome: an order submit whose reply was lost. Never retried by withRetry; the gate looks it up first
class RateLimitedError extends AppError      // temporary (HTTP 429). Has retryAfterMs?: number
class UpstreamServerError extends AppError   // temporary (5xx, network reset)
class RefusedError extends AppError          // permanent (400/401/403/422, broker rejection, mail login refused)
class NotFoundError extends AppError         // permanent (404)
class ResponseShapeError extends AppError    // permanent for that call (Zod failed on a reply)
class ConfigError extends AppError           // permanent (missing env, missing brake value, non-paper URL)
class GateRefusedError extends AppError      // permanent. Has rule: GateRule (section 4.1)
class BrakeTrippedError extends AppError     // permanent until a person resets it
class BudgetExceededError extends AppError   // permanent for the run or day (spend cap, call cap)
class InvalidTransitionError extends AppError// permanent (not in the transition table)
class ConcurrentUpdateError extends AppError // temporary (compare-and-set lost, section 5.4)
```

### 3.2 Retries, waits and timeouts

```ts
type RetryPolicy = { maxAttempts: number; retryOn: RetryClass[] }; // waits: 1 s, 2 s, 4 s (+0 to 250 ms random)
function withRetry<T>(fn: (attempt: number, signal: AbortSignal) => Promise<T>,
                      policy: RetryPolicy, ctx: { clock: Clock; label: string }): Promise<T>;
```
`withRetry` never retries `permanent` or `unknown_outcome`. Order submission has its own logic in the gate (section 4.2). Waits use `clock.sleep`, so the fake clock makes tests instant.

| Policy (Part 7.7 row) | maxAttempts | On final failure |
|---|---|---|
| `alpacaRead` (account, positions, clock, calendar, prices, orders) | 4 (1 + 3 retries) | No new buys this run, alert admin |
| `buySubmit` | 3 tries, each preceded by a client-ID lookup after a timeout | Trade `rejected` (`broker_error`), alert |
| `exitSubmit` (sell, stop cancel, stop place) | 4 per run; next `monitor` tries again | Alert and dashboard warning |
| `gemini` | 4 on the main model, then 4 on the other model | `queued` (429) or no new entries |
| `llmRepair` | 1 repair retry on invalid JSON | Drop the item, log it |
| `newsSource` | 3 (1 + 2 retries) | Next source in the chain |
| `linkCheck` | 2 plain fetches, then 1 Firecrawl | No trade on that link |
| `reportSend` | 5 (1 + 4 retries) | Next trigger sends it; alert |
| `reminderSend`, `inboxRead` | 1 per job run | Next `email-intake` run |
| `db` | 3 (waits 0.5 s, 1 s) | Do nothing risky, alert |

Timeouts per call (PROPOSAL, tune in Steps 2 to 5): Alpaca 10 s; Gemini fast 30 s, smart 60 s; news source 10 s; page fetch 10 s, Firecrawl 30 s; SMTP 20 s; IMAP 30 s; DB 10 s. A stage never starts a call whose timeout would end after its time budget (section 6.4).

**Logging without secrets.** One logger. It masks values whose key matches `key|secret|password|token|authorization|database_url|connection` and turns any email address into `***@domain`. Errors are logged as `code`, `service`, `safeDetail`. Raw request headers and URLs with credentials are never logged. Prompt text is logged only for flagged failures, masked (Part 10.2).

### 3.3 BrokerAdapter (`AlpacaBroker` paper, `SimBroker`)

```ts
interface Account {                 // deliberately has NO buyingPower field (8.3 check 6, K5)
  cash: number; equity: number; status: string;
  tradingBlocked: boolean; accountBlocked: boolean; fetchedAt: Date;
}
interface Position { symbol: string; qty: number; avgEntryPrice: number; marketValue: number;
                     currentPrice: number; fetchedAt: Date }           // long only; a short qty is an alert
interface MarketClock { timestamp: Date; isOpen: boolean; nextOpen: Date; nextClose: Date }
interface TradingDay { date: string /* YYYY-MM-DD, New York */; openUtc: Date; closeUtc: Date }
interface Asset { symbol: string; name: string; exchange: string; assetClass: string;
                  tradable: boolean; status: 'active' | 'inactive' }
interface Quote { symbol: string; price: number; at: Date }

type OrderRequest =                 // extended_hours is always false; no shorts, no margin, no options
  | { kind: 'entry_buy';       symbol: string; qty: number; type: 'market'; timeInForce: 'day'; clientOrderId: string }
  | { kind: 'exit_sell';       symbol: string; qty: number; type: 'market'; timeInForce: 'day'; clientOrderId: string }
  | { kind: 'protective_stop'; symbol: string; qty: number; type: 'stop'; stopPrice: number;
      timeInForce: 'gtc'; clientOrderId: string };                     // sell-side stop, placed after the buy fills
declare const gateBrand: unique symbol;
type GatedOrder = OrderRequest & { readonly [gateBrand]: true };      // only src/lib/safety/order-gate can build one

type OrderStatus = 'pending_new' | 'new' | 'accepted' | 'partially_filled' | 'filled' | 'canceled'
                 | 'expired' | 'rejected' | 'pending_cancel' | 'held' | 'other'; // unknown Alpaca values -> 'other' (not final)
interface BrokerOrder { brokerOrderId: string; clientOrderId: string; symbol: string; side: 'buy' | 'sell';
  type: 'market' | 'stop'; qty: number; filledQty: number; filledAvgPrice: number | null; stopPrice: number | null;
  status: OrderStatus; submittedAt: Date | null; filledAt: Date | null; raw: unknown }

interface BrokerAdapter {
  readonly kind: 'alpaca_paper' | 'sim';
  getAccount(): Promise<Account>;
  getPositions(): Promise<Position[]>;
  getClock(): Promise<MarketClock>;
  getCalendar(fromDate: string, toDate: string): Promise<TradingDay[]>;
  getAsset(symbol: string): Promise<Asset | null>;                    // null = unknown symbol
  getLatestPrices(symbols: string[]): Promise<Record<string, Quote>>;  // missing symbol = no quote
  placeOrder(order: GatedOrder): Promise<BrokerOrder>;                 // ONLY called by the order gate
  getOrderByClientId(clientOrderId: string): Promise<BrokerOrder | null>; // null = order does not exist
  cancelOrder(brokerOrderId: string): Promise<void>;                   // idempotent: already final = success
  listOrders(f: { status: 'open' | 'closed' | 'all'; after?: Date; symbols?: string[]; limit?: number }): Promise<BrokerOrder[]>;
}
```
- Every method throws only `AppError` subclasses. A `placeOrder` timeout or lost reply throws `OrderOutcomeUnknownError`.
- Code note (12 Dec): `OrderStatus` is the full verified Alpaca list (19 values incl. `done_for_day`, `replaced`, `stopped`) plus `other`. Final = `filled`, `canceled`, `expired`, `rejected`, `replaced`; `done_for_day` is not final. `BrokerOrder.qty` is nullable (notional orders, never sent by us). `Position` has a `side`. `raw` was dropped from `BrokerOrder` (it could carry account data into logs).
- `AlpacaBroker` refuses to construct unless `ALPACA_BASE_URL` is exactly the paper address (K1). `SimBroker` is used only when `SIMULATION_MODE=true`, and `AlpacaBroker` refuses to construct when it is.
- To verify by the backend-engineer in Alpaca docs (Step 2): the exact paper URL; that a separate GTC sell-stop on a held position works on paper; that a pending sell-stop "holds" shares so a market sell is refused until the stop is cancelled; `client_order_id` uniqueness rules (I read "length up to 128" on https://docs.alpaca.markets/reference/postorder, 11 Dec 2026) and whether an ID of a rejected order can be reused; calendar times are New York local and must be converted to UTC; which market-data feed the free plan gives for latest prices.
- Client order IDs (built, `src/lib/broker/order-ids.ts`; extends 8.4): `ANCH-<tradeCode>-B` buy, `ANCH-<tradeCode>-STP` stop, `ANCH-<tradeCode>-S` sell. Trade code: letters, digits, underscore. A new attempt after a **final** rejection or cancel gets a suffix `-2`, `-3`. A retry after a timeout reuses the same ID (the lookup decides). `assertIdMatchesKind` refuses an ID whose suffix does not match the order kind.
- Built helpers the gate uses (Step 2): `submitWithLookup(broker, gatedOrder, { clock, onSend })` in `src/lib/broker/submit.ts` (the irreversible line, 4.2; the **only** caller of `placeOrder`; `onSend` is where the breaker counts) and `cancelStopBeforeSell(broker, clock, stopClientOrderId)` in `src/lib/broker/stop-exit.ts` (returns `no_stop`, `cancelled` or `filled`; throws `TimeoutError` if the cancel is not yet final, so the caller does not sell).

**Reconcile contract (`src/lib/broker/reconcile.ts`, backend-engineer; as built 12 to 13 Dec).** Every job that touches money calls it first.

```ts
type ReconcileResult =
  | { status: 'fresh'; buysAllowed: boolean;   // false if account not ACTIVE or trading blocked
      account: Account; positions: Position[]; openOrders: BrokerOrder[]; freshAt: Date; discrepancies: Discrepancy[] }
  | { status: 'stale'; buysAllowed: false; reason: string /* error code */; discrepancies: [] };
type Discrepancy = untracked_position | short_or_fractional_position | quantity_mismatch
                 | position_missing | order_unmirrorable | equity_mismatch;   // see the file for fields
function reconcile(deps: { broker: BrokerAdapter; db: ReconcileDb; clock: Clock }): Promise<ReconcileResult>;
```
Rules (Alpaca wins every disagreement):
1. Read account, positions, orders of the last 3 days, and every order the DB still holds as not final (looked up by client ID, so an old GTC stop is never missed).
2. `submitted` trades: look up the entry order by client ID; copy fills; move to `open` (any fill), `rejected` or `cancelled` (zero fill, final). **Step 3** (needs `transition()`).
3. `open` trades with a stop: copy the stop's status. If the broker position is gone and the stop filled: `open -> closed`, reason `stop_loss`, exit price from the fill. **Step 3.** Until then reconcile writes a high flag `reconcile_position_missing`.
4. `closing` trades: copy sell fills; fully sold = `closed`. **Step 3.**
5. Orders at Alpaca whose ID starts `ANCH-` but are missing in `orders`: insert them (recovers a lost reply). Built.
6. **Quantity mismatch** (trade `open` or `closing`, no sell or stop fills explain it): the DB mirrors Alpaca (spec 7.4), so `trades.entry_qty` is set to Alpaca's whole-share quantity, **and** a high-severity `risk_events` row (`reconcile_quantity_mismatch`, both numbers) is written and the admin alerted. Nothing is bought or sold because of it. **Orphan** (broker position with no matching trade) or a **short or fractional** quantity: high-severity row, admin alert, ticker blocked for new buys; never adopted or sold automatically (no written reason exists, H2); a person decides using the runbook. Flags are written at most once a day per ticker and detail (stops 25 duplicate rows a day). Built.
7. Freshness: if any read fails after retries, or the data is older than 2 minutes, `status = 'stale'`, the DB is untouched and there are no new buys this run (8.4a). Exits still run on the last good broker data. Built.
8. Trade **status** changes only through `transition()` (section 5). Reconcile writes non-status mirror fields directly (order rows, `entry_qty`, snapshots, flags). Snapshot of account and positions written every run. Built.

### 3.4 NewsSource

```ts
interface NewsItem { sourceId: string; externalId: string; url: string; title: string; publisher: string;
                     publishedAt: Date; excerpt: string; tickers: string[] }
interface FetchOutcome { items: NewsItem[]; status: 'ok' | 'empty' | 'thin' | 'blocked' | 'error'; detail?: string }
interface NewsSource {
  readonly id: string; readonly tier: 1 | 2 | 3 | 4;
  fetchSince(since: Date, opts: { limit: number; signal: AbortSignal }): Promise<FetchOutcome>; // never throws
}
```
`status` lets the cycle tell a quiet day from a silent failure (7.4, 7.5 item 7). Fake: `FixtureNewsSource` reads JSON fixtures keyed by fake-clock date. Link verification and page fetching (`fetch_cache`) belong to the ai-engineer behind the same error classes.

### 3.5 LlmClient

```ts
type LlmStage = 'extract' | 'decide' | 'compliance' | 'report' | 'email' | 'judge' | 'yesno';
interface LlmRequest<T> { stage: LlmStage; promptName: string; promptVersion: string; tier: 'fast' | 'smart';
  system: string; input: string; schema: ZodType<T>; runId: string; maxOutputTokens: number }
type LlmResult<T> =
  | { ok: true; data: T; callId: string; model: string; costUsd: number }
  | { ok: false; reason: 'budget' | 'call_cap' | 'invalid_output' | 'unavailable' | 'queued'; callId?: string };
interface LlmClient { generateJson<T>(req: LlmRequest<T>): Promise<LlmResult<T>> } // never throws for AI failures
```
- Before each call: sum spend from `llm_calls`; refuse if this call's worst case (input estimate + `maxOutputTokens` at list price) could cross `AI_DAILY_BUDGET_USD` or `AI_TOTAL_BUDGET_USD`, or the run already used `MAX_LLM_CALLS_PER_RUN`.
- **Run** (DECISION, see section 10): one `decide` cycle is one run (all its stages share `runId = cycle id`). Every other job run is its own run.
- Retries and fallback model per `gemini` policy; 429 at the end = `queued`. One repair retry. Every call writes an `llm_calls` row.
- Fake: `FakeLlmClient` returns scripted JSON per (stage, input key), and can be told to fail, time out or return 429.

### 3.6 Mailer

```ts
interface OutgoingEmail { to: 'report' | 'karthik' | 'admin'; subject: string; text: string; html?: string;
                          inReplyTo?: string; references?: string[] }   // `to` is a role; the address comes from config
interface Envelope { uid: number; messageId: string; inReplyTo?: string; references: string[];
  fromAddress: string; replyTo?: string; subject: string; receivedAt: Date;
  auth: { spf: AuthVerdict; dkim: AuthVerdict; dmarc: AuthVerdict }; autoSubmitted: boolean }
type AuthVerdict = 'pass' | 'fail' | 'neutral' | 'none';
interface Mailer {
  send(msg: OutgoingEmail): Promise<{ messageId: string }>;
  listNewEnvelopes(afterUid: number, notBefore: Date, max: number): Promise<Envelope[]>; // headers only
  fetchNewText(uid: number): Promise<string>;  // called ONLY for exact-match, non-failed Karthik mail
}
```
- The mailbox is opened **read-only**: no flags, moves or deletes. "Processed" is tracked in the `emails` table (approved deviation, CLAUDE.md).
- `notBefore` = the mailbox setup timestamp; nothing older is read.
- `fetchNewText` strips signature and quoted earlier messages.
- Fake: `FakeMailer` with an in-memory inbox and outbox.

### 3.7 Clock

```ts
interface Clock { now(): Date; sleep(ms: number): Promise<void> }
```
Calendar functions are pure, over the list from `getCalendar` (signatures in `src/lib/market/types.ts`): `isTradingDay`, `nextTradingDay`, `tradingDaysBetween` (both ends included), `exitDeadlineDate(calendar, entryDate, maxHoldDays, pilotEndDate?, closeAllAtPilotEnd)` per D1 (entry day is day 1; deadline = close of trading day `maxHoldDays`; capped at `PILOT_END_DATE` for trades entered on or before it when `CLOSE_ALL_AT_PILOT_END=true`).
`SystemClock` in production. `FakeClock` has `set(date)` and `advance(ms)`, and `sleep` advances time instantly. Trading-day logic (is today a trading day, day 1 to day 3 counting, deadlines across weekends and holidays) lives in `src/lib/market` and uses `BrokerAdapter.getCalendar`, never a hard-coded date list.

---

## 4. Single order gate and order breaker (spec Part 7.5 items 1 and 2)

### 4.1 The gate (`src/lib/safety/order-gate.ts`)

```ts
type OrderIntent =
  | { purpose: 'entry'; tradeId: string; riskCheck: RiskCheckPass }   // fresh pass from the risk engine
  | { purpose: 'stop';  tradeId: string }
  | { purpose: 'exit';  tradeId: string; reason: ExitReason };
function submitOrder(intent: OrderIntent, ctx: RunContext): Promise<GateResult>;
type GateResult = { sent: true; order: BrokerOrder } | { sent: false; rule: GateRule; detail: string };
```
(Sketch from 11 Dec; the frozen signatures are in section 13.1.) It is the only code that builds a `GatedOrder`. It sends through `submitWithLookup` (`src/lib/broker/submit.ts`), which is the only caller of `BrokerAdapter.placeOrder`. Code-search tests (`tests/unit/broker-code-rules.test.ts`, `qa-code-search.test.ts`) fail on any other caller or any `as GatedOrder` cast in `src/` (15.4); in Step 3 they are tightened to "only `src/lib/safety/order-gate.ts` imports `submitWithLookup`". Checks, in order; the first failure refuses and writes a `risk_events` row:

| # | Check | Entry | Stop | Exit |
|---|---|---|---|---|
| G1 | Broker is the paper address (or `SimBroker` in simulation) | yes | yes | yes |
| G2 | `DRY_RUN` is off | yes | yes | yes |
| G3 | `TRADING_ENABLED` is on (decision A: off stops new buys only) | yes | **no** | **no** |
| G4 | Trade in the right state: entry `planned`; stop `open` with filled qty and no live stop; exit `open` or `closing` | yes | yes | yes |
| G5 | Client order ID never used (DB unique key, then broker lookup returns null) | yes | yes | yes |
| G6 | No brake active: order breaker tripped, spend cap, halts, auditor, **brake value blank or invalid** (decision B) | yes | no | no |
| G7 | Risk check passed with data under 2 minutes old | yes | no | no |
| G8 | Quantity: sell or stop qty never above the broker position qty; no other live sell order for the symbol (stop must be cancelled and confirmed cancelled before a market sell). Prevents an accidental short | no | yes | yes |
| G9 | Order breaker (section 4.3): entry refused if outside the run plan or the day's count has reached `MAX_ORDERS_PER_DAY`. Stops and exits are counted but never refused by the daily count (decision C) | yes | counted | counted |

`DRY_RUN=true` (G2) blocks every order, exits included; no position can exist in dry run, so nothing is stranded. Decisions A, B, C (Yashvi, 13 Dec 2026) mean **no switch, brake or count can block a closing sale or a protective stop for a known trade**; only G1, G2, G4, G5 and G8 can.

Then, under the trading lease (section 6.2): write the `orders` row first (status `pending_submit`), call the broker, update the row, move the trade state (`planned -> submitted` for an entry; `open -> closing` for an exit).

### 4.2 The irreversible line (7.6, 7.7)

```
submit --> reply received --> done
   |
   timeout / lost reply
   v
getOrderByClientId(id) --exists--> record it, done (never re-send)
   |
   null --> re-send same ID (entry: max 3 tries total; exit: max 4 per run)
```
A permanent refusal of an entry: trade `rejected` (`broker_error`), no retry, `risk_events` row. A permanent refusal of an exit: alert and dashboard warning at once; the next `monitor` tries again with a suffixed ID.

### 4.3 Order breaker

Two limits. Both count **broker submit attempts** (every call to `placeOrder`, including retries). Cancels are not orders; they are capped by the exit retry cap.

**Per run.** A run may send orders only for: the buys in today's saved plan (`execute` and its catch-up only), one stop per filled trade without a live stop, and one exit per `open` or `closing` trade. Attempts per client ID follow 4.2. Anything outside that list trips the breaker.

**Per day: `MAX_ORDERS_PER_DAY` working.** Largest day the rules allow, using the ceilings (Part 4.6), not the defaults:

| Item | Reasoning | Orders |
|---|---|---|
| Buys | At most `max_open_positions` new trades per day, ceiling 20. Buys happen once (in `execute`); one open trade per ticker | 20 |
| Stops | One GTC stop per filled buy | 20 |
| Sells of positions held at the open | All 20 can hit an exit on the same day (deadline, `pilot_end`, `rule_change`, `cap_protection`, `liquidate_all`, adverse news). Each trade is exited once (idempotent by trade ID) | 20 |
| Sells of positions bought today | A same-day take-profit, cap exit or rule change can close today's 20 buys too. A stop filling at Alpaca is not our submission | 20 |
| **First attempts, worst legal day** | | **80** |
| Same day at the default 10 positions | 10 + 10 + 10 + 10 | 40 |
| Worst case if every order also used every retry | 20 × 3 + 20 × 3 + 40 × 4 | 280 |

**`MAX_ORDERS_PER_DAY = 100`** (decision C, confirmed by Yashvi 13 Dec 2026). That is the 80 first attempts on the worst legal day plus 20 retry attempts (25%). Why not 280: a day that needs hundreds of retries means Alpaca is failing, and Part 7.7 already says "no new buys" in that case. Tripping costs only new buys for the rest of the day, because exits and protective stops stay allowed after a trip. At the default of 10 positions, 100 leaves 2.5 times headroom, so a normal day never trips it. If Karthik raises `max_open_positions` above 20 that is refused anyway (ceiling).

The daily count is the number of rows in `order_sends` (section 13.2) since 00:00 New York time of the trading date, so retries count and a restart cannot reset it.

**When it trips:** no new buys; stops and exits for known trades continue; `brake_events` row (`order_breaker`); high-severity `risk_events` row; admin alert; dashboard banner. Only a person resets it (a script sets `reset_by`, `reset_at`; there is no web endpoint for it).

### 4.4 Cap protection trigger (decision D, spec 8.4a)

- **Cap in force** = `hard_cap_pct` of the active rule version. Default 10 (H4). Karthik may raise it to 10 with a plain YES (Tier 2) and up to 20 only through Tier 3 (spec 11.3); 20 is the code ceiling (`HARD_CAP_CEILING_PCT`, spec 4.6). Corrected 13 Dec: earlier text said "never above 10".
- **Sell trigger** = cap in force minus 0.5 points. It is **derived by code** every time the rules are loaded; the stored `cap_exit_trigger_pct` in `STARTING_PARAMS` is not an independent setting and is never read for the decision (Step 3: the rule loader derives it; email changes to it are refused as "derived value").
- **A fresh buy never starts above the trigger:** the buy limit used by risk check 5 is `min(max_position_pct, cap - 2.0)` (TRADING_POLICY.md section 3, stricter than the trigger), counting pending orders.
- Defaults: cap 10, trigger 9.5, buys at most 8 (unchanged from D3). Worked numbers (including a Karthik email changing the cap) come from the financial-analyst in `docs/TRADING_POLICY.md` and are shown to Yashvi **before** the gate code is built (decision D).
- Above the cap in force on any check: sell at once, high-severity row, alert (8.4a). One cap exit per trade (idempotent by trade ID).

---

## 5. State machines (spec Part 7.6)

### 5.1 Trade

| From | To | When (guard) |
|---|---|---|
| (new) | planned | Risk engine approved a proposal in `decide` |
| planned | submitted | Gate sent the buy and Alpaca accepted it (or lookup found it) |
| planned | cancelled | Not sent: price moved more than 3%, re-check failed, halt or kill switch, plan stale (section 6.5) |
| planned | rejected | Gate refused with a permanent reason, or buy failed after 3 tries (`broker_error`) |
| submitted | open | Any fill (`filled_qty > 0`); partial fills keep updating qty |
| submitted | rejected | Alpaca rejected the order |
| submitted | cancelled | Order cancelled or expired with zero fill |
| open | closing | Exit sell submitted (stop cancelled first) |
| open | closed | Stop filled at Alpaca (found by reconcile), reason `stop_loss` |
| closing | closed | Sell fully filled |

Terminal: `closed`, `rejected`, `cancelled`. Every other change throws `InvalidTransitionError`. A buy partly filled when the day order ends is `open` with the filled quantity. If the buy is still `partially_filled` at the next `monitor` run, the remainder is cancelled and the stop is placed for the filled quantity (one stop per trade). A failed sell stays in `closing` and is retried by every `monitor` run until filled.

### 5.2 Confirmation (`pending_confirmations`)

| From | To | When (guard) |
|---|---|---|
| (new) | pending | Verified Tier 2 or 3 field, or a direct trade request. A never-allowed field is refused and creates no row |
| pending | pending | Reminder sent (guard `reminder_count < 8`), or Tier 3 follow-up question sent (guard `rounds < 5`; clocks restart) |
| pending | accepted | Tier 2 or trade request: Prompt G `yes`, no conditions. Tier 3: Prompt F `satisfied` and code re-checks ceilings. Sender checks passed in every case |
| pending | declined | `no`; Prompt F `decline`; 5 rounds without `satisfied`; ceiling or never-allowed breach |
| pending | superseded | A newer verified email on the same field |
| pending | expired | `now >= closes_at` (36 h after the last question); closing email sent |

Terminal: `accepted`, `declined`, `superseded`, `expired`. "Unclear" replies keep `pending` and count as a round for Tier 3 only. Silence never leads to `accepted`.

### 5.3 Job run (`job_runs`)

| From | To | When |
|---|---|---|
| (new) | started | Insert succeeded (unique on `job_name, trading_date, slot`). A duplicate insert means "already claimed": reply 200 and do nothing |
| started | succeeded | Body finished |
| started | skipped | Not a trading day, nothing to do, or a brake says so (reason stored) |
| started | failed | Error, or the row is still `started` 6 minutes after `started_at` (the function was killed at 300 s); the next trigger marks it `failed` with reason `timed_out` |

Terminal: all three. A failed slot is never re-run in place; catch-up uses a new slot name (`catchup-1` to `catchup-3`, cap 3).

### 5.4 One transition function

```ts
function transition(m: 'trade' | 'confirmation' | 'job', entityId: string,
  to: State, opts: { from: State; reason: string; patch?: Partial<Row> }): Promise<void>;
```
- Checks `(from, to)` against the machine's table; unknown pair = `InvalidTransitionError`.
- Compare-and-set in one transaction: `UPDATE ... SET status = to, ... WHERE id = $id AND status = from`, and `INSERT INTO state_transitions (machine, entity_id, from_state, to_state, reason, at)`. Zero rows updated = `ConcurrentUpdateError` (someone else moved it first). Jobs use the pooled WebSocket driver (`createDb` in `src/lib/db/client.ts`), so interactive transactions work; the HTTP driver is used only for the read-only dashboard client. Final signature: section 13.3.
- No other code writes the `status` columns. A test searches for direct writes.

---

## 6. Job flow and failure modes (spec Part 7.2 to 7.4)

Verified limits (docs/VERIFIED_FACTS.md, plus my 11 Dec checks in section 11): cron-job.org free times out after 30 s; Vercel Hobby functions run at most 300 s; Vercel's own cron is daily only; Next.js `after()` work also ends at the function's max duration.

### 6.1 Request flow

```
POST /api/jobs/<name>?slot=<slot>
 1. Check Bearer CRON_SECRET (constant-time). Fail -> 401, nothing else.
 2. check-env: paper URL and required variables. Fail -> 500 + admin alert, no work. Brake values are read
    with readBrakes() (13.1): blank or invalid -> admin alert, the run continues with buys and AI calls
    refused (decision B), so exits and stops still go out.
 3. INSERT job_runs (name, trading_date, slot, 'started'). Duplicate -> 200 {"duplicate": true}.
 4. Reply 202 {"accepted": true, "runId": ...}           <-- well under cron-job.org's 30 s
 5. after(): take the lease (6.2) -> reconcile -> job body within its budget -> transition to succeeded/skipped/failed
```
Route config: `maxDuration = 300`. Locally, `npm run job -- <name>` calls the same runner function directly and waits for it. The simulation harness calls the runner in schedule order with `FakeClock`.

### 6.2 Locks

The Neon HTTP driver cannot hold a session lock across requests, so locks are **lease rows**. PROPOSAL for the backend-engineer: a small table `job_locks (name PK, holder_run_id, expires_at)` (Part 12 lists core tables; this is a small addition the Build Lead should note). Take: `INSERT ... ON CONFLICT (name) DO UPDATE ... WHERE job_locks.expires_at < now()`. Lease length 300 s, released at the end.
- Lease `trading`: shared by every job that may place orders (`execute`, `monitor`, `sweep`, `final-check`, ad-hoc `monitor`). Two order-placing runs can never overlap. If busy, the run is `skipped` (reason `lease_busy`); the next trigger covers it.
- Lease `email`: `email-intake` (so a reminder is never sent twice, 11.3).
- Lease `decide`: one decide stage at a time.

### 6.3 Idempotency

- Slots: fixed jobs use their scheduled time (`execute` slot `1435`, `monitor` slot `1445` ... `2045`, 25 runs). `email-intake` slot is the 5-minute bucket and its date is the UTC calendar date (it runs every day). `decide` slots are stage names (6.4).
- Business idempotency backs it up: client order IDs (one per trade per role), one exit per trade, one report per trading date (`emails` row with kind `daily_report`), `reminder_count`, processed-UID records.

### 6.4 Splitting `decide` to stay under 300 s

Each stage is resumable and stores its progress in the DB. Triggers: cron-job.org calls `decide` at 12:30 and every 5 minutes until 13:15 (10 triggers), then the catch-up rules apply. Each trigger runs **the next unfinished stage** (a ratchet); when all are done the trigger is `skipped`. Stage budget: 240 s of work (60 s margin). A stage stops starting new items when the next call's timeout would cross the budget; leftover items stay `pending` for the next trigger.

| Stage (slot) | Work | Expected time |
|---|---|---|
| `sync` | Postclose catch-up if missing; reconcile; read inbox (same code as `email-intake`) | under 30 s |
| `collect` | All sources in parallel; dedupe; freshness; silent-failure check | under 60 s |
| `extract-1`..`extract-4` | Prompt A per item, 4 in parallel, until none `pending` | up to 240 s each |
| `shortlist` | Market data; link verification; evidence checks | under 120 s |
| `plan` | Prompt B once; Prompt C per entry; risk engine; save plan; cycle `ready` | under 120 s |

Locally and in simulation, stages run back to back in one process. If the plan is not `ready` by 14:15, the cycle is marked failed, no trades run, and the report says so (7.4).

### 6.5 Catch-up (7.2), with safe time limits (PROPOSAL, financial-analyst may tune)

| Missed | Detected by | Allowed until | Otherwise |
|---|---|---|---|
| `decide` stage | the next `decide` trigger | 14:15 UTC | No plan; report says "system issue" |
| `send-report` | every `email-intake` run from 13:35 | 14:25 UTC (before the 14:30 open, H8) | Sent anyway after 14:25, marked late, admin alert |
| `execute` (buys) | every `monitor` run | open + 2 h (16:30 UTC) | Planned buys `cancelled` (`stale_plan`); exits are done by `monitor` anyway |
| `sweep` | `final-check` and any `monitor` after the deadline time | the close | Alert; next morning's first run sells it (H3 breach is reported, never hidden) |
| `postclose` | `decide` stage `sync` | next day | Runs before the new cycle |

### 6.6 Failure modes

| Failure | Behaviour |
|---|---|
| Duplicate or burst trigger | Unique insert; one effect (K12) |
| Function killed at 300 s | Row stays `started`; marked `failed` after 6 min; stages resume; orders protected by write-ahead row and client-ID lookup |
| Alpaca down | Retries, then no new buys; exits retried by every `monitor`; alert |
| Gemini down or 429 | Fallback model, then `queued`; no new entries; exits run; template report |
| All news empty or boilerplate | "No news could be collected", alert (not "quiet day") |
| DB down | Reply 503 before any work; nothing risky; alert by email (does not need the DB) |
| Two copies trading | Lease is per database, so a second copy on another database is not stopped by it. Go-live checklist (7.5 item 6) plus reconcile orphan detection |
| Brake value missing or invalid | Refuse AI calls and new buys; closing sales and stops still go out (decision B); admin alert |
| Trading switched off | New buys refused; closing sales and stops still go out (decision A) |

---

## 7. Loop caps (spec Part 7.5 item 4), decided now

| Loop | Cap | Where enforced |
|---|---|---|
| Retries per outside call | Section 3.2 table (max 4 tries, 8 with fallback model) | `withRetry` |
| Repair retry for invalid AI JSON | 1 | `LlmClient` |
| AI calls per run | `MAX_LLM_CALLS_PER_RUN` (run = decide cycle) | `LlmClient` |
| AI spend | `AI_DAILY_BUDGET_USD`, `AI_TOTAL_BUDGET_USD` | `LlmClient` |
| News items extracted per cycle | 120 (PROPOSAL; ai-engineer sets it from the cost model in Step 5) | pipeline |
| Candidates checked deeply per cycle | 15 (PROPOSAL; same) | pipeline |
| Evidence per candidate | 2 link fetches, 2 market-data calls, 1 earnings lookup (9.6) | pipeline |
| Prompt B calls per cycle | 1 (plus its retries) | pipeline |
| `decide` triggers per day | 10 scheduled + catch-up until 14:15 | scheduler, ratchet |
| Orders per day | `MAX_ORDERS_PER_DAY` = 100 (decision C); stops new buys only | gate (breaker) |
| Stop-cancel confirmation polls | 5 polls, 1 s apart (`cancelStopBeforeSell`) | broker |
| Buy tries per trade | 3 | gate |
| Exit tries per trade per run | 4; at most 25 `monitor` runs a day | gate |
| Catch-up slots per job per day | 3 | job runner |
| Challenge rounds | 5 | confirmation guard |
| Reminders | 8, then 1 closing email | confirmation guard |
| Replies per incoming email | 1; never reply to `Auto-Submitted` mail (stops an auto-reply ping-pong) | email |
| Outgoing emails per day | 40 (PROPOSAL) | `Mailer` wrapper |
| Messages read per inbox poll | 50 | `Mailer` |
| Pagination (orders, news) | 10 pages | adapters |
| Simulated week | 5 trading days, fixed schedule | harness |

---

## 8. Neon compute budget (risk)

Verified 11 Dec 2026 (https://neon.com/docs/introduction/plans): Free = 100 CU-hours per project per month; smallest compute 0.25 CU (so 400 hours a month); scale to zero after 5 minutes idle, cannot be turned off; autoscaling up to 2 CU; **when a project runs out, its compute is suspended until the next billing period** (connections fail); 5 GB public data transfer per project per month.

The arithmetic:
- `email-intake` every 5 min touches the DB every 5 min, and the DB sleeps only after 5 idle minutes. So the production DB is effectively **always on**.
- Always on at 0.25 CU = 6 CU-hours a day. 100 CU-hours last about **16 days**.
- Production project created around 13 Dec: 13 to 18 Dec plus wrap-up is about 7 days, about 42 CU-hours. Safe for the pilot itself.
- **The risk:** if nothing changes after 18 Dec, the quota runs out around 29 Dec (sooner if autoscaling rises above 0.25). Then the dashboard cannot load its data. If assessors open the link after that, H11 scores zero. Exact billing-period dates are not known to me.

Proposals (smallest first):
1. Fix production compute at **min 0.25, max 0.25 CU** (devops, Step 13). Test project the same.
2. After the wrap-up email (18 Dec night), slow `email-intake` to once an hour, or stop it. The DB then sleeps between dashboard visits. **Needs Yashvi's approval**, because Part 7.2 says every 5 minutes and assessors may still email after the pilot.
3. Public pages cache their data for about 60 s (frontend-engineer), so visits do not keep the DB awake or use transfer.
4. Watch usage in the Neon console daily during the pilot (runbook item).
Not proposed: removing the 5-minute polling during the pilot (Karthik's change must be followed promptly, H9).

---

## 9. Spec conflicts and risks

| # | Parts | Issue | Smallest fix | Yashvi approval? |
|---|---|---|---|---|
| C1 | 7.5 item 1 vs 7.4, 16.3 vs 5.4 notes | The gate "refuses unless `TRADING_ENABLED` is on". But the kill switch must still allow selling to close positions (7.4, 16.3). And 5.4 says `TRADING_ENABLED=false` or `DRY_RUN=true` means "no orders are ever sent" | **RESOLVED 13 Dec 2026 (decisions A and B):** `TRADING_ENABLED=false` and a blank or invalid brake block new buys (and AI calls, for B) only; exits and protective stops for known trades still go out. `DRY_RUN=true` blocks every order. Gate table 4.1 | Approved |
| C2 | 7.2 catch-up vs H8 | A missed 13:30 report is caught by the "next monitor run", which is 14:45, after the 14:30 open. H8 needs the report before the open | `email-intake` (every 5 min) also checks "report due and not sent" from 13:35 to 14:25 | **OPEN: not yet decided by Yashvi.** Needed by Step 9 |
| C3 | 7.2 vs 300 s limit | `decide` cannot safely do everything in one 300 s function | Staged ratchet (6.4); 7.2 already allows stages. Needs 10 cron-job.org triggers for `decide`; devops must check the free plan's job count limit | No (inform) |
| C4 | 8.4 wording | "Attach a server-side stop" to a day order | Already approved: separate GTC stop after the fill. Adds the `-STP` client ID and gate rule G8 | No (already approved) |
| C5 | 11.2 / D6 "sold at once if market open" | Email intake is not an order-placing job | `email-intake` starts an ad-hoc `monitor` run right away under the trading lease | No |
| C6 | 7.2 `monitor` "adverse-news exits" | Implies news reading and AI every 15 min, which the spec does not size. Also, exits must never depend on the AI | Mandatory exits (stop, target, deadline, cap, rule change, halt) are code only. Adverse news is an extra exit: `monitor` checks new items for held tickers only, Prompt A, and a code rule decides. If AI fails, nothing is blocked. financial-analyst sets the rule | No (Build Lead to confirm scope) |
| C7 | 7.2 fixed `sweep` 20:30 | Early-close days would make 20:30 too late | Sweep at close minus 30 min from the calendar. The pilot week has no early close (to verify against the live calendar) | **OPEN: not yet decided by Yashvi.** Needed by Step 7 |
| C10 | 8.4a D3 vs 11.3 Tier 2 | A cap change by email would leave the fixed 9.5% trigger in the wrong place | **RESOLVED 13 Dec 2026 (decision D):** trigger = cap in force minus 0.5 (section 4.4). Worked numbers still to show Yashvi before the gate is built | Approved |
| C8 | Part 12 tables | No table for leases | Add `job_locks` (6.2) | Build Lead decides |
| C9 | 7.5 item 3 "per run" | "Run" undefined once `decide` is split | Run = one decide cycle (section 10) | No |
| R1 | Neon free compute | Section 8 | Section 8 (hourly inbox polling after 18 Dec) | **OPEN: not yet decided by Yashvi.** Needed before Step 13 |
| R2 | Reconcile orphans | A position Alpaca holds with no trade row (manual action, second copy) | Alert, block that ticker, person decides. No auto-sale because no written reason exists | Yes (simple question below) |
| R3 | Agent instruction vs task brief | Verified facts should go to `docs/VERIFIED_FACTS.md`; this pass was limited to this file | Build Lead copies section 11 into it | No |

Questions for Yashvi (plain words, via the Build Lead). Answered 13 Dec 2026: old questions 1 (sell when trading is off: yes, decision A) and 5 (daily limit 100: yes, decision C). Still open:
1. If the 7 pm report fails, may the system retry it every 5 minutes until 7:55 pm IST, instead of waiting until 8:15 pm? (Recommended: yes.) (C2)
2. After the pilot ends on 18 Dec, may the inbox be checked once an hour instead of every 5 minutes, so the free database stays on for the assessors? (Recommended: yes.) (R1)
3. On a day the US market closes early, may the "sell everything due today" job run 30 minutes before that early close instead of at a fixed time? (Recommended: yes.) (C7)
4. If Alpaca shows a stock the system did not buy, should it only alert and wait for a person? (Recommended: yes. This is what is built.) (R2)

---

## 10. Decisions log (disputes and settled questions)

| Date | Decision | Reason |
|---|---|---|
| 11 Dec 2026 | One `decide` cycle = one "run" for `MAX_LLM_CALLS_PER_RUN`; `llm_calls.run_id` = cycle ID | Splitting into stages must not multiply the cap |
| 11 Dec 2026 | Only `execute`, `monitor`, `sweep`, `final-check` place orders, under one `trading` lease | One place to reason about concurrent orders |
| 11 Dec 2026 | `Account` has no buying-power field | Makes K5 impossible to break by accident |
| 11 Dec 2026 | Status columns change only through `transition()` | One audit trail (`state_transitions`) |
| 12 Dec 2026 | **Keep `cacheComponents: true` and `partialPrefetching: true`** in `next.config.ts` (section 12) | Data reads are request-time by default and a forgotten boundary fails the build, instead of a dashboard silently frozen at build time |
| 12 Dec 2026 | Retry class has three values: `temporary`, `permanent`, `unknown_outcome` (`OrderOutcomeUnknownError`). `withRetry` retries only `temporary`; non-`AppError` errors are never retried | A lost order reply must never be re-sent blindly (7.6); unknown errors are treated as not safe to repeat |
| 12 Dec 2026 | Gate rule IDs and the C1 kill-switch semantics are not in the types: `GateRefusedError.rule` is text, the gate table is Step 3 | C1 and `MAX_ORDERS_PER_DAY` wait for Yashvi |
| 13 Dec 2026 | **Reconcile quantity mismatch: the DB mirrors Alpaca.** `entry_qty` is set to Alpaca's whole-share quantity and a high-severity flag is kept (rule 6, section 3.3). Replaces "flag only" | Spec 7.4 "the database mirrors it" wins; exits must sell what Alpaca actually holds, or G8 refuses or leaves shares behind (H3). The flag keeps a person informed. Backend-engineer's build is correct |
| 13 Dec 2026 | Stop client order ID is `ANCH-<code>-STP` (not `-L`) | Matches the built code and the Step 2 brief; one contract |
| 13 Dec 2026 | Decisions A to D (Yashvi) applied: gate G3, G6, G9 (4.1), breaker 100 (4.3), cap trigger (4.4), failure modes (6.1, 6.6) | Yashvi's answers, CLAUDE.md |
| 13 Dec 2026 | Brakes are read with a non-throwing `readBrakes()` for jobs; the throwing `requireBrakes()` stays for AI calls and `check-env` | A throwing read at job start would also stop exits, breaking decision B |
| 13 Dec 2026 | Breaker counts send attempts in a new append-only `order_sends` table; `risk_events` gets a `severity` column; `job_locks` table added (C8) | A per-day count must survive restarts and count retries; 7.5 item 2 asks for a "high-severity" row and today severity is only text inside `detail` |
| 13 Dec 2026 | `cap_exit_trigger_pct` is derived (cap in force minus 0.5), never an independent setting | Decision D; one source for the number |

---

## 11. Verified on 11 Dec 2026 by cto-architect (to copy into docs/VERIFIED_FACTS.md)

| Fact | Source |
|---|---|
| Next.js `after()`: work runs within the route's `maxDuration` and stops when it ends; the docs advise a background job for work that must complete | https://nextjs.org/docs/app/api-reference/functions/after |
| Alpaca create order: `client_order_id` string, length up to 128 | https://docs.alpaca.markets/reference/postorder |
| Neon Free: 0.25 CU smallest size (100 CU-h = 400 h at 0.25 CU); out of CU-hours = compute suspended until next billing period; 5 GB transfer per project per month; scale to zero after 5 min, cannot disable | https://neon.com/docs/introduction/plans |
| npm registry latest versions: next 16.5.1, drizzle-orm 0.45.4, zod 4.6.7, @google/genai 3.9.0, nodemailer 10.6.6, imapflow 2.12.2, mailparser 3.15.4, vitest 5.1.2, @neondatabase/serverless 1.2.2 | `npm view <pkg> version` (registry.npmjs.org) |

Added 12 Dec 2026 (also in `docs/VERIFIED_FACTS.md`): Alpaca reply field names for account, positions, orders, clock, calendar, assets and latest trades; full order status list; paper server address; Next.js Cache Components rules (section 12).

Not verified by me (owners in brackets): Alpaca GTC stop behaviour and share holding, paper URL, calendar early closes for 14 to 18 Dec (backend-engineer, Step 2); cron-job.org free job-count limit (devops); ImapFlow read-only open option (backend-engineer, Step 9).

---

## 12. Next.js rendering decision: keep Cache Components (12 Dec 2026)

Decision: keep `cacheComponents: true` and `partialPrefetching: true` (read in `node_modules/next/dist/docs`, Next.js 16.5.1).

Reasons:
- **Job routes are unaffected.** They are `POST` handlers, which never prerender. `maxDuration` is still allowed with Cache Components (only `dynamic`, `dynamicParams`, `revalidate`, `fetchCache` and `runtime` are removed), and `after()` works in Route Handlers either way.
- **Safer dashboard.** With Cache Components, data reads happen at request time by default, and reading uncached data outside `<Suspense>` is a build error. In the older model a page that reads the database without a request API can be prerendered at build time and show stale numbers with no error. A loud build failure is safer for H11 than a silently frozen page.
- **Caching is explicit.** The 60-second cache for public pages (section 8, proposal 3) is one `'use cache'` data helper with `cacheLife`, visible in code.
- **Future default.** The docs say both options become the default in the next major release, so turning them off would be a migration later for no gain.

Rules for every agent:
1. Job endpoints: `export async function POST` only, `export const maxDuration = 300`. No `runtime`, `dynamic` or `revalidate` exports (the build rejects them).
2. Any `GET` route that must be fresh (for example `/api/health`): call `await connection()` before reading the DB or the clock.
3. Dashboard pages: the component that reads the DB sits inside `<Suspense>` with a simple loading state; cached reads go through a `'use cache'` helper with `cacheLife` (60 s), using the read-only database user.
4. Never put `'use cache'` on anything that reads secrets, the inbox, or Alpaca for a trading decision. Trading code always reads fresh data.

Risk: Cache Components is newer, so fewer examples exist. If a page cannot be made to work within these rules, the frontend-engineer raises it to me before changing the config.

---

## 13. Step 3 interface freeze (13 Dec 2026)

Status: **FROZEN for Step 3.** The backend-engineer builds to these signatures; the qa-tester writes tests from them. Bodies are not shown on purpose. A change needs the process in CLAUDE.md ("Interfaces frozen per step"). Existing Step 2 contracts that Step 3 consumes unchanged: `BrokerAdapter`, `GatedOrder`, `OrderRequest`, `BrokerOrder`, `FINAL_ORDER_STATUSES` (`src/lib/broker/types.ts`); `submitWithLookup`, `orderSubmitError` (`submit.ts`); `cancelStopBeforeSell` (`stop-exit.ts`); `clientOrderId`, `parseClientOrderId`, `assertIdMatchesKind` (`order-ids.ts`); `reconcile`, `ReconcileResult`, `MAX_DATA_AGE_MS` (`reconcile.ts`); all error classes (`src/lib/safety/errors.ts`); `RETRY_POLICIES`, `BUY_SUBMIT_MAX_ATTEMPTS`, `withRetry`, `backoffDelayMs` (`src/lib/jobs/retry.ts`); `Clock`, `FakeClock`, calendar functions (`src/lib/market/`); `TRADE_STATUSES`, `CONFIRMATION_STATUSES`, `JOB_STATUSES`, `EXIT_REASONS`, tables (`src/lib/db/schema.ts`); `ABSOLUTE_CEILINGS` (`src/lib/risk/ceilings.ts`); `STARTING_PARAMS` (`src/lib/rules/starting-params.ts`).

Types below are new. `Db` is `ReturnType<typeof createDb>`; `Tx` is its transaction type; `DbOrTx = Db | Tx`.

### 13.1 Brake reading (`src/lib/config/env.ts`, cto-architect) and order gate (`src/lib/safety/order-gate.ts`, backend-engineer)

```ts
// env.ts (new; requireBrakes and requireTradingEnv stay as they are for AI calls and check-env)
type BrakeState = { ok: true; brakes: Brakes } | { ok: false; missing: (typeof BRAKE_VARS)[number][] };
function readBrakes(source?: Record<string, string | undefined>): BrakeState;   // never throws

// order-gate.ts
type GateRule =
  | 'G1_not_paper' | 'G2_dry_run' | 'G3_trading_disabled' | 'G4_trade_state' | 'G5_order_id_used'
  | 'G6_brake_active' | 'G7_risk_check_stale' | 'G8_quantity' | 'G9_breaker';
type ExitReason = (typeof EXIT_REASONS)[number];
type OrderIntent =
  | { purpose: 'entry'; tradeId: number; riskPass: RiskPass }                    // 13.4
  | { purpose: 'stop';  tradeId: number }
  | { purpose: 'exit';  tradeId: number; reason: ExitReason; reasonText: string };
interface GateContext {
  broker: BrokerAdapter; db: Db; clock: Clock;
  env: Pick<Env, 'ALPACA_BASE_URL' | 'TRADING_ENABLED' | 'DRY_RUN' | 'SIMULATION_MODE'>;
  brakes: BrakeState;
  activeBrakes: ActiveBrake[];          // from loadActiveBrakes (13.2): tripped breaker, spend cap, halts, auditor
  breaker: OrderBreaker;                // 13.2, created once per run
  recon: Extract<ReconcileResult, { status: 'fresh' }> | null;   // null = stale: entries refused (G7), exits use last good data
  runId: string; jobName: JobName;
}
type GateResult =
  | { sent: true; order: BrokerOrder; clientOrderId: string }
  | { sent: false; refusedBy: 'gate'; rule: GateRule; detail: string }     // risk_events row already written
  | { sent: false; refusedBy: 'broker'; code: string; detail: string };    // permanent broker refusal, DB already updated
function submitOrder(intent: OrderIntent, ctx: GateContext): Promise<GateResult>;
```
- `readBrakes` (built 13 Dec): same strict decimal parser as `requireBrakes` (which now wraps it). `missing` lists names only, never values. Upper bounds (QA-O1), anything above is treated as invalid: `AI_DAILY_BUDGET_USD` and `AI_TOTAL_BUDGET_USD` at most 10000 USD; `MAX_LLM_CALLS_PER_RUN` and `MAX_ORDERS_PER_DAY` at most 100000. Reason: a typo such as 99999999999999999999 would otherwise switch a brake off in practice. Bounds are far above any sensible pilot value, and they only add refusals, so no spec rule is weakened. `SMTP_PORT`/`IMAP_PORT` use the same digits-only parse, 1 to 65535.
- Order of checks G1 to G9 as table 4.1; the first failure returns `refusedBy: 'gate'` (a refusal never throws).
- On pass: build the `OrderRequest` (stop price from `trades.stop_price`; qty = filled qty for stops, broker position qty for exits), check `assertIdMatchesKind`, write the `orders` row (`status = 'pending_submit'`) and the trade's client-ID column, then `submitWithLookup(broker, gated, { clock, onSend: breaker.recordSend })`, then update the row and call `transition()` (`planned -> submitted` entry; `open -> closing` exit; a stop does not move the trade).
- Permanent broker refusal: entry -> `planned -> rejected` (`broker_error`) + `risk_events` row; exit or stop -> high-severity row + admin alert, trade unchanged (next `monitor` retries with a suffixed ID). Both return `refusedBy: 'broker'`. Sends all confirmed missing after the cap: same handling as a refusal (entry `rejected`, `broker_error`).
- Thrown, never swallowed: `OrderOutcomeUnknownError` (the lookup itself failed). Trade stays in its state, the `orders` row stays `pending_submit`, next reconcile settles it, admin alert. Other `AppError`s (DB) propagate to the job runner.
- Exits: the caller first calls `cancelStopBeforeSell`; `filled` means re-read the position (the stop sold it), `no_stop`/`cancelled` means sell.

### 13.2 Order breaker and brakes (`src/lib/safety/order-breaker.ts`, `src/lib/safety/brakes.ts`, backend-engineer)

```ts
interface RunAllowance {            // built from the DB at run start; anything outside it trips the breaker
  entryTradeIds: number[];          // today's saved plan; only in `execute` and its catch-up
  stopTradeIds: number[];           // open trades with filled qty and no live stop
  exitTradeIds: number[];           // open or closing trades
}
type BreakerVerdict = { ok: true } | { ok: false; why: 'outside_run_plan' | 'daily_limit' | 'tripped' | 'brake_missing' };
interface OrderBreaker {
  check(intent: OrderIntent): Promise<BreakerVerdict>;   // entries: all four refusals; stops/exits: only 'outside_run_plan'
  recordSend(clientOrderId: string, attempt: number): Promise<void>;  // inserts order_sends row; may trip (daily_limit)
}
function createOrderBreaker(deps: { db: Db; clock: Clock; brakes: BrakeState; runId: string;
  tradingDate: IsoDate; allowance: RunAllowance }): Promise<OrderBreaker>;

type BrakeName = 'order_breaker' | 'spend_cap' | 'halt' | 'auditor' | 'other';   // = brake_events.brake check list
interface ActiveBrake { id: number; brake: BrakeName; at: Date; detail: unknown }
function loadActiveBrakes(db: DbOrTx): Promise<ActiveBrake[]>;   // brake_events with reset_at IS NULL
function tripBrake(db: DbOrTx, b: { brake: BrakeName; detail: Record<string, string | number | boolean>;
  ticker?: string; at: Date }): Promise<void>;   // one transaction: brake_events + risk_events (severity 'high'); admin alert queued
```
Schema additions (backend-engineer, one migration): `order_sends (id, client_order_id, run_id, attempt, at)` append-only; `risk_events.severity text not null default 'normal'` check in (`normal`, `high`); `job_locks (name pk, holder_run_id, expires_at)` (C8; used from Step 7, created now). Reconcile's `severity=high` text moves to the column.

### 13.3 State machines (`src/lib/state/transition.ts`, `src/lib/state/tables.ts`, backend-engineer)

```ts
type Machine = 'trade' | 'confirmation' | 'job';
type StateOf<M extends Machine> = M extends 'trade' ? TradeStatus
  : M extends 'confirmation' ? ConfirmationStatus : JobStatus;               // from schema.ts constants
type RowOf<M extends Machine> = M extends 'trade' ? typeof trades.$inferSelect
  : M extends 'confirmation' ? typeof pending_confirmations.$inferSelect : typeof job_runs.$inferSelect;
type Patch<M extends Machine> = Partial<Omit<RowOf<M>, 'id' | 'status'>>;
interface Edge<M extends Machine> { from: StateOf<M>; to: StateOf<M>; guard?: (row: RowOf<M>) => string | null } // null = allowed, text = why not
const TRANSITIONS: { [M in Machine]: readonly Edge<M>[] };   // exactly the tables in 5.1, 5.2, 5.3 (incl. pending -> pending
                                                             // with guards reminder_count < 8, rounds < 5)
function createWithState<M extends Machine>(db: DbOrTx, m: M, row: Omit<RowOf<M>, 'id' | 'status'>,
  initial: StateOf<M>, reason: string, at: Date): Promise<number>;   // (new) -> planned | pending | started; audit row from_state null
function transition<M extends Machine>(db: DbOrTx, m: M, entityId: number, to: StateOf<M>,
  opts: { from: StateOf<M>; reason: string; at: Date; patch?: Patch<M> }): Promise<RowOf<M>>;
```
Throws `InvalidTransitionError` (pair not in the table, or guard refused; message names from, to and why) and `ConcurrentUpdateError` (row not in `from`). Compare-and-set plus `state_transitions` insert in one transaction (uses the caller's `Tx` if given). Only these two functions write a `status` column; a code-search test enforces it. Reconcile rules 2 to 4 (3.3) call `transition()` in Step 3.

### 13.4 Risk checks (`src/lib/risk/types.ts`, `src/lib/risk/engine.ts`, backend-engineer)

```ts
type RiskCheckId =
  | 'R01_paper' | 'R02_market_open' | 'R03_trading_on' | 'R04_news_link' | 'R05_position_cap'
  | 'R06_cash_reserve' | 'R07_open_positions' | 'R08_sector_cap' | 'R09_ticker_allowed'
  | 'R10_halts' | 'R11_floors' | 'R12_price_near_decision' | 'R13_custom_instructions';
interface Proposal { tradeCode: string; ticker: string; tier: 'A' | 'B' | 'C'; quantScore: number;
  primaryEventId: number; newsUrl: string; linkVerified: boolean; decisionPrice: number; trustUsed: number;
  compliance: 'allowed' | 'blocked' | 'not_needed' }
interface RiskInput {
  proposal: Proposal;
  rules: ActiveRules;                                            // 13.5
  recon: Extract<ReconcileResult, { status: 'fresh' }> | null;   // null -> fail R01/R05/R06 (stale data, 8.4a)
  market: { isOpen: boolean; minutesToOpen: number; latestPrice: number | null; priceAt: Date | null;
            avgDollarVolumeUsd: number | null; sector: string | null };
  switches: { paper: boolean; tradingEnabled: boolean; dryRun: boolean; brakesOk: boolean };
  pendingBuys: { ticker: string; qty: number; price: number; sector: string | null }[];  // planned + submitted, not yet in positions
  openTradeTickers: string[]; sectorOfHeld: Record<string, string | null>;
  blockedTickers: string[];                                      // rules + reconcile high flags (orphan, short, fractional)
  activeBrakes: ActiveBrake[];
  now: Date;
}
interface CheckResult { id: RiskCheckId; pass: boolean; detail: string }   // detail holds the numbers used
declare const riskBrand: unique symbol;
type RiskPass = { pass: true; qty: number; dollars: number; dataFreshAt: Date; checkedAt: Date;
  results: CheckResult[]; readonly [riskBrand]: true };          // only engine.ts builds one; G7 re-checks dataFreshAt
type RiskFail = { pass: false; failed: RiskCheckId; results: CheckResult[] };
function runRiskChecks(input: RiskInput): RiskPass | RiskFail;  // pure, synchronous, no I/O; all 13 run, first failure named
function recordRiskResult(db: DbOrTx, cycleId: number | null, ticker: string, r: RiskPass | RiskFail): Promise<void>;
```
`decide` runs it to plan; `execute` runs it again with fresh data just before the gate (8.3 "before any order"). Sizing: tier % of equity (cash from Alpaca, never buying power, K5) x trust scaling, rounded **down** to whole shares; zero shares = fail R11.

**How each of the 13 checks plugs in: PLACEHOLDER, to be completed from `docs/TRADING_POLICY.md` (financial-analyst) before the backend builds `engine.ts`.**

| # | ID | Inputs (frozen) | Formula and boundary (from TRADING_POLICY.md) |
|---|---|---|---|
| 1 | R01_paper | `switches.paper`, `recon` | TBD |
| 2 | R02_market_open | `market.isOpen`, `minutesToOpen` | TBD ("about to be open" window) |
| 3 | R03_trading_on | `switches.tradingEnabled`, `dryRun`, `brakesOk` | TBD |
| 4 | R04_news_link | `proposal.primaryEventId`, `newsUrl`, `linkVerified` | TBD |
| 5 | R05_position_cap | `recon.positions`, `pendingBuys`, `rules.derived.buyLimitPct`, `capInForcePct`, equity | TBD (counting pending orders; 4.4) |
| 6 | R06_cash_reserve | `recon.account.cash`, `equity`, `pendingBuys`, `rules.params.cash_reserve_pct` | TBD |
| 7 | R07_open_positions | `openTradeTickers`, `pendingBuys`, `max_open_positions` | TBD |
| 8 | R08_sector_cap | `market.sector`, `sectorOfHeld`, `pendingBuys`, `max_sector_pct` | TBD (unknown sector rule) |
| 9 | R09_ticker_allowed | `blockedTickers`, `openTradeTickers`, positions | TBD |
| 10 | R10_halts | `activeBrakes`, `rules.params.daily_loss_halt_pct`, `drawdown_halt_pct` | TBD |
| 11 | R11_floors | `latestPrice`, `avgDollarVolumeUsd`, `min_price_usd`, `min_avg_dollar_volume_usd`, `min_trade_size_usd` | TBD |
| 12 | R12_price_near_decision | `decisionPrice`, `latestPrice`, `priceAt`, `skip_if_above_decision_price_pct` | TBD |
| 13 | R13_custom_instructions | `proposal.compliance`, `rules.customInstructions` | TBD |

### 13.5 Rule versions (`src/lib/rules/types.ts`, `src/lib/rules/loader.ts`, backend-engineer)

```ts
type RuleParams = { [K in keyof typeof STARTING_PARAMS]: /* same keys, number types widened */ };  // Zod schema RuleParamsSchema
interface ActiveRules {
  versionId: number; effectiveFrom: Date; params: RuleParams; customInstructions: string[];
  derived: { capInForcePct: number; capExitTriggerPct: number; buyLimitPct: number };   // 4.4
}
function deriveCapNumbers(p: RuleParams): ActiveRules['derived'];          // pure
function checkCeilings(p: RuleParams): { ok: true } | { ok: false; breaches: string[] };   // ABSOLUTE_CEILINGS + hard_cap_pct <= 20 + max_position_pct <= cap - 2
function loadActiveRules(db: DbOrTx, at: Date): Promise<ActiveRules>;    // latest effective_from <= at
function createRuleVersion(db: DbOrTx, v: { patch: Partial<RuleParams>; customInstructions?: string[];
  createdBy: 'system' | 'email'; sourceEmailId?: number; note: string; at: Date }): Promise<number>;   // append-only
```
`loadActiveRules` throws `ConfigError` when no version exists, the params fail Zod, or a ceiling is breached (callers: no new buys, exits continue). `createRuleVersion` refuses a ceiling breach and any patch to `cap_exit_trigger_pct` (derived, 4.4). Hard cap (corrected 13 Dec): `ceilings.ts` exports `HARD_CAP_TIER2_MAX_PCT = 10` and `HARD_CAP_CEILING_PCT = 20` (spec 4.6, 11.3 Tier 3 "up to 20%"); `checkCeilings` refuses above 20, not 10.

### 13.6 Step 3 as-built review (cto-architect, 13 Dec 2026)

Accepted deviations from the freeze (recorded, no change needed):
- Breaker and brake helpers live in `src/lib/safety/breaker.ts` (not `order-breaker.ts` + `brakes.ts`). `loadActiveBrakes`/`tripBrake` take `ReconcileDb`.
- The daily order count uses `orders.send_attempts` (summed for orders created on the New York trading date) instead of an `order_sends` table. Retries still count; a restart cannot reset it. Section 4.3 wording about `order_sends` is superseded.
- `risk_events.severity` values are `low`, `medium`, `high` (default `medium`), not `normal`/`high`.
- `job_locks` not created yet; it is needed from Step 7 (C8) and must come with that step's migration.
- Gate order is G1-G7, G9, then G8 (stop cancelled before the position re-read). Same refusals; G8 needs the breaker answer first so no cancel happens for a refused sell.
- `llm_calls.prompt_version` holds `name@version` (no separate column). Acceptable for 10.2 "prompt name and version" until the column fix below lands.

Resolved items: hard-cap text (sections 4.4, 13.5) now says Tier 3 up to 20; decisions A to D checked in the gate, breaker and LLM client; single order gate confirmed by the code-search test; dashboard reads `pending_confirmations` without `thread_message_ids` and emails by domain only.

Re-check (13 Dec 2026): the four open items above are closed.
- Reconcile rules 2 and 4 built in `settleTrade` (`src/lib/broker/reconcile.ts`): every move goes through `transition()` with a `from` guard; only `submitted`/`closing` trades are read, so a second run changes nothing. A buy that ends final with a partial fill opens the trade with the filled quantity; a sell closes the trade only when fully filled (a partial sell leaves it `closing`).
- G7 uses `GateContext.hardCapPct` (absent = 10, never above 20).
- Migration 0003 adds `llm_calls.prompt_name` and `output_json`; the read-only role grants `llm_calls` cost columns only and no longer grants `thread_message_ids`. Re-running the script removes old column grants (a table-level REVOKE also revokes column privileges).

**Binding note for Steps 6 and 7 (gate callers).** Every caller of `submitOrder` with `purpose: "entry"` must pass `hardCapPct: rules.params.hard_cap_pct` from `loadActiveRules` (Zod-checked). Never pass a computed, blank or hard-coded value. The default of 10 is a backstop only; relying on it ignores a Karthik-approved cap change. Step 6/7 review checks this, with a test that a raised cap reaches G7.


---

## 14. Steps 6 to 9 interface freeze and GO/NO-GO (13 Dec 2026)

Status: **FROZEN for Steps 6 to 9** (cto-architect). Builders build to these signatures; qa-tester writes tests from them. Bodies are not shown on purpose. A change needs the CLAUDE.md process ("Interfaces frozen per step"). Step 3 contracts (section 13, 13.6) are consumed unchanged, including the binding note: every `purpose: "entry"` call passes `hardCapPct: rules.params.hard_cap_pct`.

Types used below: `Db` (`src/lib/db/client.ts`), `DbOrTx` (`src/lib/state/types.ts`), `Env`, `BrakeState` (`src/lib/config/env.ts`), `JobName`, `JobResult`, `DecideStage` (`src/lib/jobs/types.ts`), `IsoDate`, `Clock` (`src/lib/market/types.ts`), `Proposal`, `RiskPass` (`src/lib/risk/types.ts`), `NewsSource`, `Mailer`, `Envelope`, `LlmClient`.

### 14.0 Decisions taken here (architecture, no spec wording changed)

| # | Decision | Reason |
|---|---|---|
| E1 | **No `job_locks` table** (supersedes 6.2 and 13.6 "needed from Step 7"). A lease is "the lowest-id `started` row in the lease group that is younger than `STALE_RUN_MS` wins". Group `trading` = `ORDER_PLACING_JOBS`; group `email` = `email-intake` plus `decide` slot `sync`. A run that is not the winner finishes `skipped` (`lease_busy`) | The unique `job_runs` row already exists; two concurrent claimers always agree on the lowest id, so exactly one proceeds. One table fewer (delivery plan section 2) |
| E2 | Every job starts with `reconcile()` (7.4), run by the job runner, not by handlers. A failed or stale reconcile gives `recon = null`: entries refused (G7), exits use the last good data | One place for "reconcile first" |
| E3 | `DRY_RUN=true`: `decide` runs fully and saves `planned` trades; `execute` sends nothing and moves each `planned` trade to `cancelled` with reason `dry_run` (no gate call, no `risk_events` row) | Keeps the one-open-trade-per-ticker index free for the next day; plans stay visible on the dashboard |
| E4 | Admin alerts are **queued** as outbound `emails` rows (category `admin_alert`, `sent_at` null, deterministic `message_id` so one alert per key per day). `email-intake` sends queued rows. Before Step 9 exists they stay queued and are visible in the DB | Steps 6 and 7 can raise alerts without waiting for Step 9; a mail outage never blocks a trading job |
| E5 | Adverse-news exits (C6) use `events` rows only (code rule, TRADING_POLICY section 5). `monitor` never calls the AI to decide an exit. Fresh intraday news for held tickers depends on question Y4 (14.9) | Exits never depend on the AI |
| E6 | `cycles` is a stage ratchet, not a 7.6 state machine: its `stage` column is written directly by the decide handler. One cycle per trading date (unique) | Only trades, confirmations and job runs are machines (7.6) |
| E7 | Daily report and wrap-up are idempotent by a deterministic `message_id` (`<report-YYYY-MM-DD@anchorline.local>`, `<wrapup@anchorline.local>`) written before sending; a row with `sent_at` null is retried, a row with `sent_at` set is never resent | One report per trading date (6.3) without a new table |
| E8 | Every owner first commits **stubs** of its exported signatures (wave 0, 5 minutes) that return a safe "not built" value, so the other streams compile against frozen types from the start | Parallel work without waiting on unfinished files |

### 14.1 Schema additions (one migration `0004_steps6to9.sql`, backend-engineer A only; nobody else edits `schema.ts`)

| Table | Addition |
|---|---|
| `cycles` | `stage text not null default 'sync'` check in (`sync`,`collect`,`extract`,`shortlist`,`plan`,`ready`,`quiet`,`failed`); `shortlist jsonb`; `decision_call_id integer` FK `llm_calls`; `started_at`, `updated_at`; **unique** `trading_date` |
| `news_items` | `cycle_id integer` FK; `extract_status text not null default 'pending'` check in (`pending`,`done`,`dropped`,`failed`); `extract_reason text` |
| `trades` | `learned_at timestamptz` (learning done marker) |
| `source_trust_history` | unique (`source_id`,`trade_id`) where `trade_id` is not null (learning cannot run twice) |
| `portfolio_snapshots` | `trading_date date`, `kind text` check in (`open`,`monitor`,`postclose`) (daily-loss base equity; Account has no `last_equity`) |
| `emails` | `imap_uid integer` (inbox high-water mark); `trading_date date` (report day); `confirmation_id integer` FK `pending_confirmations` |
| `pending_confirmations` | `field text` (supersede by field); `ticker text` (trade request); `source_email_id integer` FK `emails`; `used_cycle_id integer` FK `cycles` (priority watch consumed) |

Read-only role: grant the new columns the dashboard needs (`cycles.stage`, `snapshots.kind`), nothing from `emails` beyond what 13.6 already allows.

### 14.2 Job runtime (`src/lib/jobs/`, built by backend-engineer B under cto-architect ownership; route in `src/app/api/jobs/[name]/route.ts`, backend-engineer B)

```ts
// context.ts
interface JobDeps {
  db: Db; broker: BrokerAdapter; clock: Clock; env: Env; brakes: BrakeState;
  llm: LlmClient | null;                       // null when brakes are not ok (decision B): no AI calls
  mailer: Mailer | null;                       // null when mail settings are blank; alerts stay queued (E4)
  news: { primaries: NewsSource[]; fallbacks: NewsSource[] };
}
function createJobDeps(env: Env): Promise<JobDeps>;   // SIMULATION_MODE: SimBroker, fixture news, fake LLM, SimMailer
interface JobRun { runId: number; jobName: JobName; tradingDate: IsoDate; slot: string; late: boolean;
  startedAt: Date; deadline: Date;                      // startedAt + STAGE_BUDGET_MS
  recon: Extract<ReconcileResult, { status: 'fresh' }> | null; isTradingDay: boolean }
type JobHandler = (run: JobRun, deps: JobDeps) => Promise<JobResult>;

// registry.ts: the only map from name to handler; imports handlers/<name>.ts (fixed paths, 14.8)
const JOB_HANDLERS: Record<JobName, JobHandler>;

// runner.ts
function resolveSlot(name: JobName, now: Date, db: Db): Promise<string>;   // fixed time, monitor floor slot, 5-min bucket, or next decide stage
function claimJob(name: JobName, slot: string | undefined, deps: JobDeps)
  : Promise<{ claimed: true; run: Omit<JobRun, 'recon' | 'deadline'> } | { claimed: false }>;
function executeClaimed(run: Omit<JobRun, 'recon' | 'deadline'>, deps: JobDeps): Promise<JobResult>;
  // failTimedOutRuns -> not a trading day (except email-intake) => skipped -> lease (E1) -> reconcile (E2)
  // -> handler -> finishJobRun. Any thrown error => failed + queued admin alert. Never rethrows.
function runJob(name: JobName, slot: string | undefined, deps: JobDeps): Promise<JobResult | { duplicate: true }>;  // claim + execute, awaited (CLI, simulation, ad-hoc monitor, catch-up)

// lease.ts
type LeaseGroup = 'trading' | 'email' | 'none';
function leaseGroupOf(name: JobName, slot: string): LeaseGroup;
function holdsLease(db: DbOrTx, group: LeaseGroup, runId: number, now: Date): Promise<boolean>;

// catchup.ts (time limits from 6.5; Y1 changes the report row)
function dueCatchups(db: Db, now: Date, calendar: TradingDay[]): Promise<{ job: JobName; slot: string }[]>;  // slots catchup-1..3 only

// alerts.ts (E4)
function queueAlert(db: DbOrTx, a: { key: string; subject: string; text: string; at: Date }): Promise<void>;  // never throws, no secrets, no addresses
```
Route `POST /api/jobs/[name]?slot=`: `maxDuration = 300`; constant-time Bearer check -> 401; name not in `JOB_NAMES` or slot not `^[a-z0-9-]{1,20}$` -> 400; `requireTradingEnv` fails -> 500 plus alert; DB unreachable -> 503; `claimJob` duplicate -> 200 `{duplicate:true}`; else `after(() => executeClaimed(...))` and 202 `{accepted:true, runId}` (well under the 30 s cron-job.org limit). No `runtime`, `dynamic` or `revalidate` exports (section 12).
`scripts/run-job.ts` (`npm run job -- <name> [slot]`) and `scripts/dev-scheduler.ts` call `runJob` directly (devops-release-engineer).

Callers: route and scripts -> `runJob`/`claimJob`; `monitor` and `email-intake` -> `dueCatchups` -> `runJob`; `email-intake` -> `runJob('monitor', 'adhoc-<emailRowId>')` for D6 (C5, cap 1 per email).

### 14.3 Step 6: decide cycle (pipeline `src/lib/pipeline/`, ai-engineer; risk planning and handler, backend-engineer B)

Pipeline: news -> extractor (A) -> shortlist (score, market data, link check, evidence) -> decision (B) -> compliance (C) -> risk engine -> save plan. The gate is not called in Step 6.

```ts
// src/lib/pipeline/types.ts (ai-engineer)
interface PipelineDeps { db: Db; llm: LlmClient | null; clock: Clock;
  market: Pick<BrokerAdapter, 'getAsset' | 'getLatestPrices' | 'getDailyBars'>;
  news: JobDeps['news']; linkDeps: LinkCheckDeps }
interface StageArgs { cycleId: number; tradingDate: IsoDate; llmRunId: string /* `cycle-<id>`, section 10 */;
  deadline: Date; previousClose: Date; isTradingDay: boolean; priorityTickers: string[] }
type StageOutcome = { status: 'done' } | { status: 'more'; left: number }
  | { status: 'quiet'; reason: string } | { status: 'failed'; reason: string };
function collectStage(a: StageArgs, d: PipelineDeps): Promise<StageOutcome>;    // collectNews + saveNewsItems, cycle_id set; 'no_news_collected' => quiet + alert
function extractStage(a: StageArgs, d: PipelineDeps): Promise<StageOutcome>;    // Prompt A, 4 parallel, cap 120 items/cycle, stops at deadline
function shortlistStage(a: StageArgs, d: PipelineDeps): Promise<StageOutcome>;  // score (8.2, policy), priority tickers first, deep-check cap 15,
                                                                                // verifyLink + assessEvidence; stores cycles.shortlist; stopped candidates -> risk_events (rule_id = evidence question)
interface PlannedEntry { proposal: Proposal; reason: string; supportingEventIds: number[]; sector: string | null; decisionCallId: number;
  market: RiskInput['market'] }   // market data gathered in shortlistStage
interface ProposeResult { entries: PlannedEntry[]; exitReviews: { ticker: string; action: 'hold' | 'exit'; reason: string }[];
  daySummary: string; aiFailed: boolean }
function proposeStage(a: StageArgs, d: PipelineDeps): Promise<ProposeResult>;   // Prompt B once, Prompt C per entry with custom instructions;
                                                                                // code drops unknown IDs/tickers; llm null or failure => aiFailed, no entries
interface ScoreInput { materiality: number; surprise: number; confirmed: boolean; novelty: 'new' | 'follow_up' | 'repeat';
  pricedIn: 'low' | 'medium' | 'high'; trust: number; movePct: number | null }
function computeQuantScore(x: ScoreInput): number;                              // pure, 0..100, formula from TRADING_POLICY (financial-analyst)
function scoreThreshold(x: { completed: number; open: number; target: 20; sessionsLeft: number; base: number; floor: number }): number;  // pace logic 8.2, never below floor
function adverseNewsTickers(db: DbOrTx, held: string[], since: Date, rules: ActiveRules): Promise<Set<string>>;  // E5, code rule

// src/lib/risk/plan.ts (backend-engineer B)
function planEntries(db: Db, x: { cycleId: number; tradingDate: IsoDate; entries: PlannedEntry[]; rules: ActiveRules;
  recon: JobRun['recon']; switches: RiskInput['switches']; activeBrakes: ActiveBrake[]; now: Date })
  : Promise<{ planned: number[]; rejected: { ticker: string; failed: RiskCheckId }[] }>;
  // runRiskChecks per entry in order (pendingBuys grows with each approval), createWithState(trade 'planned'),
  // recordRiskResult; updates cycles.entries_proposed/approved/quiet_reason
// src/lib/broker (backend-engineer A, wave 0): BrokerAdapter gains
getDailyBars(symbols: string[], days: number): Promise<Record<string, DailyBar[]>>;  // feed=sip, end = now - 20 min (VERIFIED_FACTS 55); Sim returns fixtures
interface DailyBar { date: IsoDate; open: number; high: number; low: number; close: number; volume: number }
```
Handler `src/lib/jobs/handlers/decide.ts` (backend-engineer B): reads `cycles.stage` for today (creates the row at `sync`), runs exactly one stage per trigger: `sync` (postclose catch-up via `dueCatchups`, inbox read via `processInbox` when built, else skip) -> `collect` -> `extract` (slots `extract-1..4`; after `extract-4` leftovers are marked `failed`, reason `budget`) -> `shortlist` -> `plan` (`proposeStage` then `planEntries`) -> `ready`. After 14:15 UTC an unfinished cycle becomes `failed` and the report says "system issue". Brakes not ok or `llm` null: stages that need AI end the cycle `quiet` with reason "AI unavailable, no new entries" (7.4).
`send-report` handler skeleton in Step 6: `buildDailyReport` (14.6) stored as an outbound `emails` row; sent only if `mailer` is set (Step 9).

### 14.4 Step 7: orders, stops, monitor, exits (backend-engineer A)

```ts
// src/lib/jobs/trading.ts
function buildGateContext(run: JobRun, deps: JobDeps, rules: ActiveRules, allowance: RunAllowance): Promise<GateContext>;  // hardCapPct = rules.params.hard_cap_pct (13.6)
function runExitScan(run: JobRun, deps: JobDeps, scope: 'all' | 'deadline_only'): Promise<ExitSummary>;
  // per open/closing trade: evaluateCap, ruleChangeNeeded, adverseNewsTickers, decideExit; exit => cancelStopBeforeSell then
  // submitOrder({purpose:'exit'}); hard breach (> cap) => sell at once + high-severity risk_events row + alert (8.4a);
  // trades in `closing` are retried every run (4 tries per run, section 7)
function placeMissingStops(run: JobRun, deps: JobDeps, rules: ActiveRules): Promise<number>;
  // fully filled open trades with no live stop: set stop_price (stopPrice) and exit_deadline_date (deadlineFor) once, submitOrder({purpose:'stop'})
  // partial buy still open at the next monitor: cancel remainder first (5.1)
function runEntries(run: JobRun, deps: JobDeps, rules: ActiveRules): Promise<EntrySummary>;
  // execute only: DRY_RUN => cancel all planned (E3); after open + 2 h => cancel 'stale_plan'; else fresh RiskInput, runRiskChecks again,
  // fail => planned -> cancelled with the failed check; pass => submitOrder({purpose:'entry', riskPass})
function takeSnapshot(db: Db, recon: JobRun['recon'], kind: 'open' | 'monitor' | 'postclose', tradingDate: IsoDate, spy: number | null): Promise<void>;
function checkHalts(run: JobRun, deps: JobDeps, rules: ActiveRules): Promise<HaltState>;   // evaluateHalts; newlyTripped => tripBrake('halt') + alert
interface ExitSummary { exitsSent: number; exitsFailed: number; stopsFilled: number }
interface EntrySummary { sent: number; cancelled: number; refused: number }

// src/lib/safety/auditor.ts
type AuditFinding = { rule: 'H2' | 'H3' | 'H4' | 'H5' | 'H6'; tradeId: number | null; detail: string };
function auditRules(db: Db, recon: JobRun['recon'], rules: ActiveRules, now: Date): Promise<AuditFinding[]>;  // any finding => tripBrake('auditor') + alert

// src/lib/jobs/settle.ts
function settleClosedTrades(db: Db, market: Pick<BrokerAdapter, 'getDailyBars'>, now: Date): Promise<number>;  // exit_price, pnl_usd/pct, market_move_pct (SPY)
```
Handlers (backend-engineer A): `execute` (halts -> exit scan -> stops -> entries, sells before buys, 8.4), `monitor` (halts -> exit scan -> stops -> snapshot -> auditor -> catch-ups), `sweep` (`runExitScan('deadline_only')` at `sweepTime`), `final-check` (re-run sweep for anything still not closed), `postclose` (`settleClosedTrades` -> `learnFromClosedTrades` (14.5) -> snapshot `postclose` -> auditor -> `sendWrapUp` on `PILOT_END_DATE` (14.6)). All under the `trading` lease except `postclose` (`none`; it sends no orders).

### 14.5 Step 8: learning (`src/lib/learning/trust.ts`, ai-engineer; formula from TRADING_POLICY, financial-analyst)

```ts
interface TrustUpdate { sourceId: number; tradeId: number; old: number; new: number; weight: 1 | 0.5; reason: string }
function trustStep(x: { old: number; weight: 1 | 0.5; tradePct: number; spyPct: number | null }): number;  // pure; 9.5 formula + SPY adjustment; clamp 0.10..0.95
function learnFromClosedTrades(db: Db, at: Date): Promise<TrustUpdate[]>;
  // closed trades with pnl set and learned_at null; one transaction per trade: history rows (exit reason, market move),
  // sources.current_trust/n_credited/n_wins, trades.learned_at. Re-run changes nothing.
```
Consumers: `postclose`; decide reads `sources.current_trust` (already the case in news/trust.ts), so the change is used the next cycle (9.5 item 5).

### 14.6 Step 9: email and reports (backend-engineer B; prompts already exist, prompt-engineer reviews wording)

```ts
// src/lib/email/gmail.ts   createGmailMailer(env: Env): Mailer            // Nodemailer SMTP; ImapFlow opened read-only, never flags/moves/deletes
// src/lib/email/sim-mailer.ts  class SimMailer implements Mailer { inbox: ...; sent: OutgoingEmail[] }   // tests and SIMULATION_MODE
// src/lib/email/verify.ts
type SenderVerdict = 'verified' | 'weakly_verified' | 'failed' | 'other_sender';
function checkSender(e: Envelope, karthik: string): { verdict: SenderVerdict; reason: string };   // pure; exact From, Reply-To, SPF/DKIM/DMARC (11.2)
// src/lib/email/intake.ts
interface IntakeSummary { read: number; applied: number; pending: number; refused: number; otherSenders: number }
function processInbox(deps: JobDeps, now: Date): Promise<IntakeSummary>;
  // afterUid = max(emails.imap_uid); notBefore = MAIL_IGNORE_BEFORE; max 50. Non-Karthik: minimal row (domain, date, category), no body,
  // no AI, no reply. Karthik: fetchNewText -> reply to a pending item? -> handleReply; else Prompt D -> per-field classifyChange:
  // tier 1 createRuleVersion; tier 2/3 openConfirmation; never allowed refused; one reply in thread; D6 => ad-hoc monitor
function sendQueued(deps: JobDeps, now: Date): Promise<number>;            // alerts (E4) and unsent report rows, cap 40/day (section 7)
// src/lib/email/confirm.ts
function openConfirmation(db: Db, x: { kind: 'rule_change' | 'trade_request'; tier: 2 | 3; field: string | null; ticker: string | null;
  patch: unknown; riskNumbers: unknown; sourceEmailId: number; now: Date }): Promise<{ id: number; refCode: string }>;  // supersedes same field
function handleReply(deps: JobDeps, c: PendingRow, msg: IncomingMessage, now: Date): Promise<void>;  // Prompt G (tier 2, trade) / Prompt F (tier 3) + code ceilings
function runConfirmationTimers(deps: JobDeps, now: Date): Promise<{ reminders: number; closed: number }>;  // 4 h reminders (<8), 36 h close; via transition()
function priorityTickers(db: DbOrTx, tradingDate: IsoDate): Promise<string[]>;  // accepted trade requests not yet used (D8); decide marks used_cycle_id
// src/lib/email/templates.ts  code-written texts: rule reply, challenge (CHG-nnnn), reminder, closing, question answer
// src/lib/reports/daily.ts
function buildDailyReport(db: Db, x: { tradingDate: IsoDate; now: Date; llm: LlmClient | null }): Promise<OutgoingEmail>;  // 11.1 sections; numbers from DB; Prompt E or template
function buildWrapUp(db: Db, now: Date, llm: LlmClient | null): Promise<OutgoingEmail>;
function sendWrapUp(deps: JobDeps, now: Date): Promise<void>;              // E7 idempotent
```
`email-intake` handler: lease `email` -> `sendQueued` -> `processInbox` -> `runConfirmationTimers` -> report catch-up (Y1). All confirmation status changes go through `transition()`.
Dependencies to install locally (needs Build Lead approval, no global install): `nodemailer`, `imapflow`, `mailparser` and their types. Versions in section 11.

### 14.7 Who calls whom

```
cron/CLI -> route|run-job -> runner(claim, lease, reconcile) -> handler
decide   -> pipeline.collect/extract/shortlist/propose -> llm (A, B, C) ; risk/plan.planEntries -> runRiskChecks -> createWithState
execute  -> trading.checkHalts -> runExitScan -> placeMissingStops -> runEntries -> runRiskChecks -> safety.submitOrder (only road to broker)
monitor  -> same minus entries -> takeSnapshot -> auditRules -> catchup.dueCatchups -> runJob(execute|sweep)
postclose-> settleClosedTrades -> learning.learnFromClosedTrades -> takeSnapshot -> auditRules -> reports.sendWrapUp
email-intake -> email.sendQueued -> processInbox (llm D, F, G; rules.createRuleVersion; confirm.*) -> runConfirmationTimers -> runJob(monitor adhoc | send-report catchup)
send-report -> reports.buildDailyReport -> emails row -> mailer.send
```

### 14.8 File ownership (one owner per file; nobody edits another's file)

| Owner | Files |
|---|---|
| backend-engineer A (Stream A) | `src/lib/db/schema.ts`, `migrations/0004_*`, `src/lib/db/readonly-role.sql`; `src/lib/broker/{types,alpaca,sim}.ts` (`getDailyBars`); `src/lib/jobs/trading.ts`, `settle.ts`; `src/lib/jobs/handlers/{execute,monitor,sweep,final-check,postclose}.ts`; `src/lib/safety/auditor.ts` |
| backend-engineer B (Streams B wiring and C) | `src/lib/jobs/{context,registry,runner,lease,catchup,alerts}.ts`; `src/lib/jobs/handlers/{decide,send-report,email-intake}.ts`; `src/app/api/jobs/[name]/route.ts`; `src/lib/risk/plan.ts`; `src/lib/email/{gmail,sim-mailer,verify,intake,confirm,templates}.ts`; `src/lib/reports/{daily,wrapup}.ts` |
| ai-engineer | `src/lib/pipeline/{types,collect,extract,shortlist,score,propose,adverse}.ts`; `src/lib/learning/trust.ts`; `tests/fixtures/news/*` additions via qa-tester request |
| financial-analyst | `docs/TRADING_POLICY.md` new sections: quant score and pace (8.2), priced-in threshold, daily-loss base equity, learning step and SPY adjustment (9.5) |
| prompt-engineer | `src/prompts/*` only if a Step 6 to 9 test shows a prompt defect; `tests/evals/*` |
| devops-release-engineer | `scripts/run-job.ts`, `scripts/dev-scheduler.ts`, `package.json` scripts and the approved deps |
| qa-tester | `tests/**` (new: `tests/simulation/day-cycle.test.ts`, `tests/email/*`, unit files per module), `docs/QA_REPORT.md` |
| security-reviewer | `docs/SECURITY_REVIEW.md` (Step 9 review) |
| cto-architect | this file; review at each step gate |

Stubs (E8): handler files owned by A are created as stubs by B in wave 0 only if A has not created them yet; A then owns them. Simplest rule: **A creates its five handler stubs in wave 0**, B creates its three.

### 14.9 Tests (written from this freeze; QA independent)

- Unit (pure): `resolveSlot`, `leaseGroupOf`, lease winner with two rows, `dueCatchups` limits (6.5), `computeQuantScore`, `trustStep` boundaries (0.10, 0.95, weight 0.5, SPY), `checkSender` (exact, look-alike, Reply-To, fail, neutral), tier routing, report sections order and quiet-day wording.
- Integration (PGlite, existing `_db-test-utils.ts`): route 401/400/200 duplicate/202; runner never rethrows and marks `failed`; `planEntries` second entry sees the first as pending; DRY_RUN cancels planned (E3); entry receives raised `hard_cap_pct` at G7 (13.6 binding note); exits run with `TRADING_ENABLED=false`, blank brake, tripped breaker, active halt; learning re-run is a no-op; confirmation timers 8 reminders then close, silence never accepts; other-sender row has no body/address; report sent once on a duplicate trigger.
- Simulation: `tests/simulation/day-cycle.test.ts` runs a full day (decide stages, send-report, execute, 25 monitors, sweep, final-check, postclose) on SimBroker, FakeClock, fixture news, fake LLM, SimMailer; then 5 days for Step 11. Kill criteria touched: K-tests for gate, breaker, H3 deadline, H4 cap, H8 report.
- Each step gate: `tsc --noEmit`, lint, full suite once (CLAUDE.md).

### 14.10 Risks

1. Shortlist quality and `quant_score` formula not yet written (financial-analyst, wave 0); without it shortlist cannot be finished.
2. Shared Gemini key 429s make extract slow; the 4-trigger extract cap may leave items unread (logged, not silent).
3. `getDailyBars` uses SIP with a 20-minute lag; prices for R12 still come from IEX latest trades (VERIFIED_FACTS 46, 55).
4. Gmail read-only and sender-check behaviour can only be proven with Yashvi's real mailbox (open item in CLAUDE.md); the code is tested on SimMailer first.
5. `after()` work dies at 300 s; stages and the lease's 6-minute stale rule cover it, tested by killing a run in simulation.
6. Neon compute (section 8) unchanged by this design.

### 14.11 Questions for Yashvi (genuine spec conflicts only; recommendation first)

- **Y1 (C2, spec 7.2 vs H8), needed for Step 9:** if the 7 pm IST report fails, may the system retry every 5 minutes until 7:55 pm IST, instead of waiting for the 8:15 pm check (which is after the US open)? Recommended: yes.
- **Y2 (C7, spec 7.2), needed for Step 7:** may the "sell what is due today" job run 30 minutes before the close shown by Alpaca's calendar instead of at a fixed 2:00 am IST? On normal days this is the same time; it only differs on early-close days (none in 14 to 18 Dec). Recommended: yes.
- **Y3 (R2), needed for Step 7:** if Alpaca shows a stock the system did not buy, alert and wait for a person, never sell it automatically? Recommended: yes (this is how it is built).
- **Y4 (C6, spec 7.2 "adverse-news exits" in `monitor`), needed for Step 7:** news is read once a day at 6 pm IST. Should the system also re-check news for the stocks it holds once an hour during US hours (at most 10 news items and 10 small AI calls an hour)? Recommended: yes, it adds about 15 minutes of build. If no, bad news on a held stock is only acted on the next day; stop-loss, target and deadline sells are unaffected.

### 14.12 GO/NO-GO (cto-architect, 13 Dec 2026)

- **Steps 6 and 7: GO** for wave 0 now, and for wave 1 once wave 0 compiles (`tsc --noEmit`) and the financial-analyst's scoring section exists. Each step still needs Yashvi's approval of its plan (Build Lead).
- **Step 8: GO** after the learning section in TRADING_POLICY.md exists (wave 0).
- **Step 9: GO for code on SimMailer.** NO-GO for the real mailbox until (a) the Build Lead approves installing `nodemailer`, `imapflow`, `mailparser` locally, (b) Yashvi has put the system mailbox address and App Password in `.env.local` herself, (c) Y1 is answered.
