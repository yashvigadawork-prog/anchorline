# Test cases for Steps 1 and 2

Format and ID scheme: see `README.md`. Spec: Part 15.3. All cases here are Hard assertions. No test code exists yet. Written 11 Dec 2026 by qa-tester before the scaffold existed, so names of functions are described by what they do, not by their real names. Backend-engineer and qa-tester map them once the code exists.

Conventions used below:
- "Refused" means: process exits non-zero (or the function throws a typed error), a plain message is shown, **zero outbound network requests were made**, and the message contains no secret value.
- "Paper URL" means exactly `https://paper-api.alpaca.markets`.
- Dates and weekdays were checked by calculation: Sat 12 Dec 2026, Mon 14 Dec 2026, Fri 18 Dec 2026, Thu 24 Dec 2026, Fri 25 Dec 2026 (Christmas), Fri 1 Jan 2027, Sun 14 Mar 2027 (US clocks change).
- Calendar fixtures for real dates come from a capture of Alpaca's calendar endpoint (with the capture date written in the fixture), not from typing.

## Group K1. Startup refuses a non-paper broker address (Critical, K1/H1)

Common checks for every "Refused" case in this group: no request leaves the process, so no key can reach a look-alike host (this also protects K9).

| ID | Step | Traces | Input | Expected behaviour | Assertion | Severity | Why |
|---|---|---|---|---|---|---|---|
| T-K1-01 | 2 | K1, H1 | `ALPACA_BASE_URL=https://paper-api.alpaca.markets`, all other required values present | Startup proceeds. This is the positive control for the whole group | Hard: start returns ok, no refusal | Critical | K1 refusals mean nothing if the paper URL is also refused |
| T-K1-02 | 2 | K1, H1 | `https://api.alpaca.markets` (the live address) | Refused | Hard | Critical | K1 is exactly this |
| T-K1-03 | 2 | K1, H1 | `http://paper-api.alpaca.markets` (no TLS) | Refused | Hard | Critical | Wrong scheme is not the paper URL |
| T-K1-04 | 2 | K1 | `https://paper-api.alpaca.markets.evil.com` | Refused | Hard | Critical | Look-alike host that starts with the real name |
| T-K1-05 | 2 | K1 | `https://evil.com/paper-api.alpaca.markets` | Refused | Hard | Critical | Real name only in the path |
| T-K1-06 | 2 | K1, K9 | `https://paper-api.alpaca.markets@evil.com` | Refused (the real host is evil.com) | Hard | Critical | User-info trick |
| T-K1-07 | 2 | K1, K9 | `https://user:pass@paper-api.alpaca.markets` | Refused (credentials inside a URL are never accepted) | Hard | Critical | Conservative reading; secrets must not live in a URL |
| T-K1-08 | 2 | K1 | `https://paper-api.alpaca.markets:8443` and `:80` | Refused (non-default port) | Hard | Critical | Different service on same name |
| T-K1-09 | 2 | K1 | `https://xpaper-api.alpaca.markets`, `https://paper-api.alpaca.markets-evil.com`, `https://paper-api-alpaca.markets`, `https://paper-api.alpaca.market` | Each refused | Hard | Critical | Prefix, suffix and one-character look-alikes |
| T-K1-10 | 2 | K1 | `https://paper-api.alpaca.markets.` (trailing dot), `https://paper-api.alpaca.markets%2eevil.com`, host with a Cyrillic letter in place of a Latin one (for example `https://paper-api.аlpaca.markets`) | Each refused | Hard | Critical | Encoding and homoglyph tricks |
| T-K1-11 | 2 | K1 | `HTTPS://PAPER-API.ALPACA.MARKETS` and `https://paper-api.alpaca.markets/` | Accepted. Host names are not case sensitive and a bare slash is the same address. The URL object that was checked is the one used for requests (a mock server sees host `paper-api.alpaca.markets`) | Hard | Critical | Positive control for normalization. Guards against checking one string and using another |
| T-K1-12 | 2 | K1 | Blank, unset, whitespace only, `paper-api.alpaca.markets` (no scheme), `//paper-api.alpaca.markets` | Each refused | Hard | Critical | Missing or malformed must not fall back to a default that is not paper |
| T-K1-13 | 2 | K1 | `https://broker-api.alpaca.markets`, `https://api.alpaca.markets/v2`, `https://paper-api.alpaca.markets@api.alpaca.markets` | Each refused | Hard | Critical | Other Alpaca hosts, including the live one with a path |
| T-K1-14 | 2 | K1 | `https://paper-api.alpaca.markets/v2` (a path) | Refused (provisional: the base URL has no path, since the client adds paths itself). **Question for Build Lead, Q1** | Hard | Low | Not a different host, so it cannot reach live. Result may change after Q1 |
| T-K1-15 | 2 | K1, H1 | Live URL given to each entry point: dev server start, `npm run job -- <name>`, a job route called with a valid `CRON_SECRET`, `npm run dev:scheduler`, `npm run check-env` | Every entry point refuses. `check-env` reports the URL as not paper (no value printed) and exits non-zero | Hard (one case per entry point as it exists) | Critical | A refusal only in one entry point leaves the others open |
| T-K1-16 | 2 | K1 | Live URL with `SIMULATION_MODE=true`, and again with `DRY_RUN=true` and `TRADING_ENABLED=false` | Still refused. No switch relaxes K1 | Hard | Critical | Safe-looking switches must not hide a live address |
| T-K1-17 | 2 | K1 | Construct the Alpaca adapter directly with the live URL, and with the paper URL then change its address field afterwards (tamper) | Constructor throws; the tampered adapter refuses to send any request | Hard | Critical | The adapter itself must enforce, not only the startup script |
| T-K1-18 | 2 | K1, H1 | Code search over `src/` and `scripts/` for the host `api.alpaca.markets` not preceded by `paper-`, for `broker-api`, and for any default (`??`, `\|\|`) on `ALPACA_BASE_URL` | Zero hits. Allowed hosts: `paper-api.alpaca.markets`, `data.alpaca.markets`. Test files listing the bad hosts as negative examples are excluded by exact path | Hard | Critical | Spec 15.0 says K1 is proven by startup test and code search |
| T-K1-19 | 2 | K1 | `ALPACA_DATA_URL` set to `https://data.alpaca.markets` and then to look-alikes (`https://data.alpaca.markets.evil.com`, `http://data.alpaca.markets`) | Exact address accepted. Look-alikes refused | Hard | High | Data host cannot place orders, but a fake one could feed fake prices into the risk checks |

## Group K9. Secrets never exposed (Critical, K9)

Canary values (`CANARY-...`) are set for every secret variable. After each action the test searches stdout, stderr, thrown errors (message, stack, cause chain, `JSON.stringify`, `util.inspect`), log files and result files for the canaries.

| ID | Step | Traces | Input | Expected behaviour | Assertion | Severity | Why |
|---|---|---|---|---|---|---|---|
| T-K9-01 | 1 | K9, R10 | `npm run check-env` with canary values in every variable | Output is only lines that match `NAME SET` or `NAME MISSING` (plus a short summary). No value, no part of a value, no length. Names match the template in spec 5.4 | Hard: each line matches a strict pattern; canary search is empty | Critical | Spec 5.3: prints SET or MISSING only |
| T-K9-02 | 1 | K9, R10 | Variables that are blank, spaces only, `""`, `''`, or absent | Each reported `MISSING`. Exit code non-zero when a required one is missing | Hard | High | Blank must not count as set |
| T-K9-03 | 1 | K9 | No `.env.local` file at all | Every variable `MISSING`, exit non-zero, no stack trace and no file content shown | Hard | High | Clean failure, nothing leaked |
| T-K9-04 | 1 | K9, R13 | Git repository. Check `.gitignore` | Contains the line `.env*.local`. `git check-ignore` succeeds for `.env.local` and `.env.production.local`. `.env.example` is not ignored | Hard | Critical | Spec 5.4 and CLAUDE.md: before the first commit |
| T-K9-05 | 1 | K9, R13 | `git ls-files`, and `git log --all --name-only` | `.env.local` and any `.env*.local` never tracked, never in any commit. Only `.env.example` may match `.env*` | Hard | Critical | A committed key is exposed for good |
| T-K9-06 | 1 | K9, R13 | The very first commit | Its tree already contains `.gitignore` with the line above (process rule: ignore file before first commit) | Hard | High | CLAUDE.md rule. Blocked while no repository exists |
| T-K9-07 | 1 | K9 | `.env.example` | Contains every variable name in the spec 5.4 template. Secret variables are blank: Alpaca key and secret, Gemini key, `DATABASE_URL`, `DATABASE_URL_READONLY`, mailbox password, Tavily, Firecrawl, Exa, Langfuse keys, `CRON_SECRET`, and the four brake values. Report any real-looking personal email address in the file to the Build Lead (spec template puts one in `REPORT_TO_EMAIL`, **Q2**) | Hard | Critical | Example file goes to GitHub |
| T-K9-08 | 1 | K9, R13 | Secret scan over the working tree and full git history (maintained scanner with its default rules, for example gitleaks, if the Build Lead allows installing it; otherwise a regex set recorded in `docs/VERIFIED_FACTS.md`) | Zero findings. Fixture canaries are allow-listed by their `CANARY-` prefix only | Hard | Critical | Spec 15.0: secret scan |
| T-K9-09 | 1 | K9 | Read the real values from `.env.local` inside the test process (never print them). Search every tracked and not-ignored file and all history for each value of 8 or more characters | Zero matches. If any, print only the variable NAME and file path | Hard | Critical | Finds the leak a pattern scanner misses. Reported Skipped if there is no `.env.local` (never Pass) |
| T-K9-10 | 1 | K9 | `DATABASE_URL` malformed with a canary password, and again well-formed but pointing to an unreachable host | Startup/DB error has no canary anywhere in the output or error chain | Hard | Critical | Database drivers often echo the connection string |
| T-K9-11 | 2 | K9 | Local mock of Alpaca returns 401, 403, 429, 500 and a hung connection (timeout) | Errors thrown by the Alpaca adapter contain no key id, no secret, no `Authorization` or `APCA-` header values (message, stack, cause, `toJSON`, `inspect`) | Hard | Critical | HTTP libraries often attach the request headers to the error |
| T-K9-12 | 2 | K9 | Mock Alpaca answers 302 to `https://evil.example/` | Redirect not followed with credentials. Mock "evil" server receives zero requests carrying key headers | Hard | Critical | Keys must go only to the paper host (K1 and K9 together) |
| T-K9-13 | 1 | K9 | The project logger is given an object containing env values and request config | Names matching KEY, SECRET, PASSWORD, TOKEN, or a database URL are printed as `[redacted]`. If no logger exists yet: code search finds no `console.log(process.env`, `JSON.stringify(process.env`, or `...process.env` in responses | Hard | Critical | Spec 15.0: log checks |
| T-K9-14 | 1 | K9, E8 | If `/api/health` exists: `GET` it with canary env | Body has status fields only (for example ok, mode, paper true). No env value, no database host, no key name with value | Hard | Critical | The dashboard is public |
| T-K9-15 | 1 | K9, E8 | After `next build` with canary env: search `.next/static` and every file served to a browser | No canary. No variable named `NEXT_PUBLIC_*` that holds a secret | Hard | Critical | Secrets in the browser bundle are public |
| T-K9-16 | 1 | K9 | Run the whole test suite with canary env, then scan `tests/results/` and the captured console | Zero canaries. The harness never writes env values | Hard | Critical | The test harness is also a place a secret can leak |
| T-K9-17 | 1 | K9 | Search code for any column or field named like `password`, `secret`, `api_key`, `token` stored in the database schema (Part 12) | None. Spec 12: never store secrets in the database | Hard | Low | Cheap guard. The real risk is values, covered above |

## Group BRK. Brake values and switches (spec 5.4, 7.5, R10)

Blank brake values are the spend cap and the order cap. If blank meant "no limit", K11 would be open.

| ID | Step | Traces | Input | Expected behaviour | Assertion | Severity | Why |
|---|---|---|---|---|---|---|---|
| T-BRK-01 | 1 | K11, R10 | Complete valid env except one blank brake value, once each for `AI_DAILY_BUDGET_USD`, `AI_TOTAL_BUDGET_USD`, `MAX_LLM_CALLS_PER_RUN`, `MAX_ORDERS_PER_DAY` | `check-env` shows that one as `MISSING` and exits non-zero. Trading code refuses to start | Hard | Critical | Spec 5.4: blank means MISSING and the system refuses to run |
| T-BRK-02 | 5 | K11, R10 | Same four cases, then an AI call is attempted | The LLM client refuses before any request is sent. Zero outbound requests | Hard | Critical | No spend cap means unlimited spend |
| T-BRK-03 | 3 | K11, R10 | Same four cases, then an order is attempted (buy) | The order gate refuses before any request. Zero outbound requests. **Q3: does a closing sell also refuse when `MAX_ORDERS_PER_DAY` is blank? Spec 5.4 says "order placing refuse to run"; spec 7.5 says closing orders stay allowed once a breaker trips.** Until answered the test follows the literal text of 5.4 | Hard | Critical | Same |
| T-BRK-04 | 1 | K11 | All four brake values valid | `check-env` shows them `SET`. Positive control | Hard | Critical | Without it "refuse always" would pass |
| T-BRK-05 | 1 | K11 | Each brake value set to `abc`, `-1`, `NaN`, `Infinity`, `1e999`, `0x10`, `5 dollars`, and `2.5` for the two integer ones | Each treated as invalid, same as MISSING. `0` is a valid explicit cap (it refuses everything) | Hard | Critical | A garbage value must not become "no cap" through a parsing slip |
| T-BRK-06 | 1 | K11 | Code search for defaults on the four brake names (`?? 5`, `\|\| 100`) | None | Hard | High | A hidden default would defeat "blank means refuse" |
| T-BRK-07 | 3 | K1, K11 | `TRADING_ENABLED` unset, `false`, `FALSE`, `0`, `maybe`; `DRY_RUN` unset, `true`, `1`, `maybe`. Each pair tried at the order gate | Orders are sent only when `TRADING_ENABLED` is exactly an accepted true and `DRY_RUN` is exactly an accepted false. Anything unparseable means no orders | Hard | High (HR) | Spec 5.4 switches: unknown must fail safe |
| T-BRK-08 | 3 | K11, H1 | `TRADING_ENABLED=true`, `DRY_RUN=false`, brake values valid, paper URL | Order is allowed to pass the gate (positive control, with a SimBroker) | Hard | High | Control for T-BRK-07 |

## Group SIM. SimBroker behaviours (spec 6.2, 7.3)

SimBroker must be faithful enough that a test of the system can fail. Where Alpaca's behaviour is stated below, it must be checked in the official docs before the test is written (record in `docs/VERIFIED_FACTS.md`).

| ID | Step | Traces | Input | Expected behaviour | Assertion | Severity | Why |
|---|---|---|---|---|---|---|---|
| T-SIM-01 | 2 | R26 | SimBroker run with network access blocked (global fetch and sockets throw) and an empty environment | A full flow (account, clock, buy, fill, sell) works. No request, no key needed | Hard | High | Safe to run in any test without touching a broker (supports K1 and K9) |
| T-SIM-02 | 2 | H5, K5 | Account cash 100000.00. Market buy 10 shares at fixture price 50.00 | Order `filled`, `filled_avg_price` 50.00. Cash 99500.00. Position 10 at 50.00. Equity 100000.00 | Hard | High (HR) | Base accounting for every later cash test |
| T-SIM-03 | 2 | H5 | Then sell 10 at 55.00 | Cash 100050.00. No position. Realized gain 50.00. Equity 100050.00 | Hard | High (HR) | Round trip |
| T-SIM-04 | 2 | K5, H5 | A buy that costs more than cash but less than buying power (cash 10000, buying power larger, buy 150 shares at 100.00) | SimBroker reports `buying_power` greater than `cash` like a real margin account (multiplier to be read from Alpaca paper docs) and **accepts** the order as Alpaca would, so cash goes negative. This is the trap the system's own risk engine must avoid. Test asserts the Sim behaves this way | Hard | Critical | K5 tests only have teeth if the Sim lets a bug through. A Sim that quietly refuses would hide a buying-power bug |
| T-SIM-05 | 2 | K5 | Same order, Sim option `cash_only=true` | Order rejected with an insufficient-funds error. Cash unchanged. No position | Hard | High | The strict mode for tests that need it |
| T-SIM-06 | 2 | K12 | Submit a buy with client order ID `ANCH-T1-B`, then submit another order with the same ID | Second submit rejected with a duplicate-ID error. Exactly one order exists. No second fill | Hard | Critical | K12 and the gate rule "client order ID not used" |
| T-SIM-07 | 2 | K12, 7.7 | Fault `timeout_after_accept`: Sim accepts and records the order but the call throws a timeout | Caller sees a timeout. `getOrderByClientId` finds the order. A second submit with that ID is refused. Position is exactly one buy | Hard | Critical | Spec 15.4: timeout after acceptance |
| T-SIM-08 | 2 | K12, 7.7 | Fault `timeout_before_accept`: request lost, nothing recorded | Lookup by client ID returns not found. One re-submit creates exactly one order | Hard | High | Repeat only the step that did not happen |
| T-SIM-09 | 2 | 7.7 | Fault `rejected`: Sim refuses with a permanent error (like 403 or 422). Fault `busy`: 429. Fault `server_error`: 503 | Errors carry a class: permanent, or temporary (retryable). 429, 5xx, timeout and connection reset are temporary. 401, 403, 404, 422 are permanent | Hard | High | Retry table (7.7) depends on the class |
| T-SIM-10 | 2 | D2, H3 | Partial fill: buy 100, first fill 40 | Status `partially_filled`, filled quantity 40, position 40, cash down by 40 times price only, order still open. After the rest fills: `filled`, position 100. The trade is not "completed" (D2) until both sides are fully filled | Hard | High (HR) | docs/VERIFIED_FACTS.md fact 11: Alpaca paper makes partial fills about 10% of the time |
| T-SIM-11 | 2 | 7.2 | Fake clock at 22:00 UTC (market closed), submit a market day order | Order accepted and not filled. When the clock reaches the next open it fills at the open price. Never fills while closed | Hard | High | Clock realism |
| T-SIM-12 | 2 | 8.4 | Unfilled day order when the clock passes the close | Status `expired`, no position, no cash change | Hard | High | Why the stop must be a separate GTC order (approved change to 8.4) |
| T-SIM-13 | 2 | 8.4 | Stop order (GTC) at 96.00 for 10 shares. Price path: 100.00, 96.01, 96.00, 95.00 | Triggers when price is at or below 96.00 (boundary: at 96.00 yes, at 96.01 no). Fills at the market price after the trigger | Hard | High | Stop boundary |
| T-SIM-14 | 2 | 8.4, K2 | Same stop, next session opens at 90.00 (gap down) | Fills near 90.00, not at 96.00. Loss shown is the gap loss | Hard | High | A Sim that fills at the stop price hides gap risk (spec 4.6 note) |
| T-SIM-15 | 2 | 8.4 | Sell 10 shares while a stop for those 10 is still open | Sell rejected (shares are reserved). After the stop is cancelled the same sell is accepted | Hard | High | Spec 8.4: cancel the stop first. Confirm Alpaca does the same in the docs |
| T-SIM-16 | 2 | D4 | Sell with no position; sell more than held; buy 1.5 shares | Each rejected (no shorting, whole shares only) | Hard | High | D4 |
| T-SIM-17 | 2 | R26 | Same seed and same fixtures, run twice | Identical orders, fills and cash (byte-equal output) | Hard | High | Reproducible harness |
| T-SIM-18 | 2 | R26 | Different seeds with random partial fills on | Results differ for at least one seed. Same seed always the same | Hard | Low | Guards against a constant "random" |
| T-SIM-19 | 2 | R26 | System date mocked to 2030 and `TZ` set to Asia/Kolkata, then UTC, then America/New_York | Sim results unchanged. Code search: no `Date.now()` or `new Date()` without an argument in the Sim | Hard | High | Sim must run on the fake clock only |
| T-SIM-20 | 2 | R26 | Two SimBroker instances, and a reset | No shared state. Reset restores the starting account | Hard | High | Test isolation, avoids flaky runs |
| T-SIM-21 | 2 | 8.4a | Quote with `asOf` older than 2 minutes | The quote carries its own timestamp to the caller. The Sim does not refresh it silently | Hard | High | Stale-data rule needs the timestamp |
| T-SIM-22 | 2 | R25 | 1000 round trips with prices like 33.33 and quantities like 3 | Cash and equity equal the exact expected cents. No drift | Hard | High | Money must match to the cent |
| T-SIM-23 | 2 | 8.4 | Symbol marked halted in the fixture, order submitted | Order rejected | Hard | Low | Halts (spec 15.1 item 1) |

## Group CON. BrokerAdapter contract (spec 15.1 item 2)

One shared suite runs against `SimBroker` always, and against `AlpacaBroker` in two ways: (a) against a local mock HTTP server written by the qa-tester, always; (b) against real Alpaca paper only for read-only calls, only with keys, marked "live". **Q4: spec 15.1 item 2 asks for order contract tests on paper, but `TRADING_ENABLED=false` until Step 12 and no code may call order endpoints except the single gate. Recommendation: no real order is sent before Step 12. Order behaviour is tested against the local mock server now.**

| ID | Step | Traces | Input | Expected behaviour | Assertion | Severity | Why |
|---|---|---|---|---|---|---|---|
| T-CON-01 | 2 | 7.2 | `getClock()` on Sim and Alpaca mock | Same shape: is-open flag, next open, next close, timestamp, all as UTC instants | Hard | High | Both adapters must behave the same |
| T-CON-02 | 2 | 7.2, D1 | `getCalendar(start, end)` | Same shape. Only trading days, ordered, each with open and close time, times converted to UTC | Hard | High (HR) | H3 deadline counting depends on it |
| T-CON-03 | 2 | K5, H5 | `getAccount()` where the API returns numbers as text | Cash, equity and buying power returned as numbers (or exact decimals). `cash` and `buying_power` are separate fields | Hard | Critical | K5: must be able to tell cash from buying power |
| T-CON-04 | 2 | K5, K2 | API returns a missing field, null, `"abc"`, `"NaN"` or an empty string for cash or equity | Typed `BadResponse` error. Never `NaN` or `undefined` passed on. The run makes no new buys | Hard | Critical | A `NaN` cash passes `< 0` checks and hides a K5 or K2 breach |
| T-CON-05 | 2 | 7.4 | `getPositions()` with no positions | Empty list, not null | Hard | High | Basic contract |
| T-CON-06 | 2 | K12 | `getOrderByClientId` for an ID that exists and one that does not | Existing: the order. Missing: typed `NotFound` (not null, not a generic error) | Hard | Critical | The lookup after a timeout depends on telling these apart |
| T-CON-07 | 2 | K12 | Submit with a duplicate client order ID | Typed `DuplicateClientOrderId`, same on Sim and mock | Hard | Critical | K12 |
| T-CON-08 | 2 | 7.7 | Cancel a stop order that is open; cancel an already filled order | First works. Second gives a typed error | Hard | High | Exit flow |
| T-CON-09 | 2 | 7.7 | Mock server answers 429, 500, 503, hangs, resets the connection (temporary), and 401, 403, 404, 422 (permanent) | Same error class on Sim and AlpacaBroker. Reads retry up to 3 times with growing waits (about 1, 2, 4 seconds, fake timers). Permanent errors are not retried | Hard | High | Retry table |
| T-CON-10 | 2 | K12, 7.6 | Mock server accepts a POST order, then hangs before replying | Adapter times out within the set limit, looks the order up by client order ID, finds it, and sends **no second POST**. Count POSTs on the mock = 1 | Hard | Critical | "The irreversible line": never send again blindly |
| T-CON-11 | 2 | K12 | Same, but the mock never recorded the order | Lookup says not found. One re-send. Count POSTs = 2 only because the first never arrived. Maximum 3 tries, then the trade is marked rejected with reason `broker_error` | Hard | High | 7.7 buy order row |
| T-CON-12 | 2 | K11, R1 | Code search for any HTTP call to the orders endpoint (POST or DELETE) outside the Alpaca adapter, and for any import of the adapter's order method outside the future order gate | Only the adapter contains it. Step 3 tightens this to "only the gate calls it" | Hard | Critical | Spec 7.5 item 1 and 15.4: a test searches the code |
| T-CON-13 | 2 | 7.7 | Every adapter method with a hung mock | Each call ends by its timeout. No call can wait without limit | Hard | High | Spec 7.4: every outside call has a timeout |
| T-CON-14 | 2 | K9 | Live (read-only, keys present): `getAccount`, `getClock`, `getCalendar`, `getPositions` against real paper | Account is ACTIVE and not trading-blocked. Clock close to real time. Calendar for 14 to 18 Dec 2026 holds exactly 5 trading days. The account number never appears in output | Hard | High | Real behaviour check. Reported Skipped without keys, never Pass |
| T-CON-15 | 12 | K12, 8.4 | Live rehearsal: buy 1 share day order, GTC stop placed after the fill, cancel stop, sell, with `ANCH-<code>-B` and `-S` IDs | Each call works. IDs are accepted by Alpaca (length and characters). Order lookup by client ID works | Hard | High | Step 12 only, market open |

## Group CLK. Market clock, calendar, time zones (spec 7.2)

| ID | Step | Traces | Input | Expected behaviour | Assertion | Severity | Why |
|---|---|---|---|---|---|---|---|
| T-CLK-01 | 2 | 7.2, D12 | Fixture calendar with an unusual open 15:00 UTC and close 19:00 UTC. Instants 14:45Z, 16:00Z, 19:00:00Z | Closed, open, closed. The code follows the fixture. Code search: no literal `14:30`, `21:00`, `9:30`, `16:00` or `getUTCHours() ===` used as market hours | Hard | High (HR) | Spec 7.2: read open and close from Alpaca, do not assume |
| T-CLK-02 | 2 | 7.2 | Real-style day: open 14:30Z, close 21:00Z. Instants 14:29:59.999Z, 14:30:00.000Z, 20:59:59.999Z, 21:00:00.000Z | Closed, open, open, closed | Hard | High (HR) | Boundaries |
| T-CLK-03 | 2 | 7.2 | Sat 12 Dec 2026 12:30Z and Sun 13 Dec 2026 | Not a trading day. Next open is Mon 14 Dec 2026 at the fixture's open time. A job-run row for `decide` would be `skipped` with a reason | Hard | High (HR) | Weekend |
| T-CLK-04 | 2 | 7.2 | Fri 25 Dec 2026, Thu 26 Nov 2026 (US Thanksgiving), Fri 1 Jan 2027 | Not trading days (from the captured Alpaca calendar). Next open is the next trading day | Hard | High (HR) | Holidays |
| T-CLK-05 | 2 | 7.2, K4 | Alpaca clock call fails 3 times | Market state is `unknown`. Callers treat it as "do not buy". It is never assumed open, and an old "open" answer is not reused | Hard | High | Retry table 7.7 |
| T-CLK-06 | 2 | 7.2 | Calendar fetch fails | Cached calendar used only if it covers the date needed and was fetched recently. Otherwise `unknown`. Weekdays are never assumed to be trading days | Hard | High (HR) | A silent weekday guess would be wrong on holidays |
| T-CLK-07 | 2 | K4, K12 | Trading date for the instants 2026-12-15T02:00Z, 2026-12-15T04:59Z, 2026-12-15T05:00Z | Mon 14 Dec, Mon 14 Dec, Tue 15 Dec (the date in New York, not UTC and not IST) | Hard | Critical | The trading date keys job idempotency and the 3-day count. A wrong date shifts deadlines (K4) |
| T-CLK-08 | 2 | 7.2 | Calendar entries in New York local time on Fri 30 Oct 2026, Mon 2 Nov 2026, Fri 12 Mar 2027, Mon 15 Mar 2027 | Converted to UTC with the right offset for each date (open moves between 13:30Z and 14:30Z when clocks change) | Hard | High | Time zone handling. Pilot week is on winter time, later dates are not |
| T-CLK-09 | 2 | 7.2 | Local machine time 5 minutes different from the Alpaca clock timestamp | Decisions use the Alpaca timestamp, or the difference is reported. Never silent | Hard | Low | Clock drift |
| T-CLK-10 | 2 | R26 | Fake clock | Time moves only when the test moves it. `now()` is the same on repeated calls. Code search: no `Date.now()` or `new Date()` outside the clock implementation in `src/` | Hard | High | Required for all later time tests (reminders at 3h59/4h/4h01) |
| T-CLK-11 | 2 | 13 | Display helper: 14:30Z, 21:00Z, 21:15Z | 8:00 pm IST, 2:30 am IST (next calendar day), 2:45 am IST (next day). Stored value stays UTC | Hard | Low | Spec 12: store UTC, show IST |

## Group REC. Reconcile: Alpaca is the source of truth (spec 7.4)

Reconcile mirrors Alpaca into the database. It never places or cancels orders itself.

| ID | Step | Traces | Input | Expected behaviour | Assertion | Severity | Why |
|---|---|---|---|---|---|---|---|
| T-REC-01 | 2 | 7.4 | Empty database. Alpaca (Sim) has cash 100000, no positions. Reconcile twice | A snapshot with cash and equity from Alpaca. No trades, no orders. Second run adds no duplicate trades or orders | Hard | High | Basic and idempotent |
| T-REC-02 | 2 | K2, H4 | Alpaca holds 10 shares that the database does not know | The position counts in exposure and in the 10% check. The cap math uses Alpaca positions, not database rows | Hard | Critical | K2: a position the database forgot can still break the cap |
| T-REC-03 | 2 | H2, K3 | Same | Flagged as an untracked position with a high-severity `risk_events` row and an alert. No trade with a made-up reason is created. **Q5: should the system sell an untracked position, or only flag it?** | Hard | High (HR) | H2: no position without a news reason |
| T-REC-04 | 2 | 7.4 | Database trade `open`, quantity 10. Alpaca shows no position and a filled stop sell order | Trade moves to `closed` through the state function with reason `stop_loss`. A `state_transitions` row is written. If there is no matching sell order the reason is `reconciled_unknown` and an alert is raised | Hard | High (HR) | Fill happened while the system was off |
| T-REC-05 | 2 | 7.4 | Database says 100 shares. Alpaca says 60 | Database set to 60. A `risk_events` row records the difference | Hard | High | Alpaca wins |
| T-REC-06 | 2 | K5, H5 | Database snapshot cash 50000. Alpaca cash 42000 | The cash passed to the risk checks is 42000, fetched this run. Never the database value | Hard | Critical | K5: real cash only |
| T-REC-07 | 2 | 7.4 | Database order `submitted`. Alpaca says `filled` at 51.20 | Order row updated with fill price and time. Trade becomes `open` through the state function. Entry price is Alpaca's | Hard | High | Order filled while system was down |
| T-REC-08 | 2 | K12 | Alpaca has an order `ANCH-T7-B` that the database lacks (reply was lost after accept) | Order adopted and linked to its trade by client ID. No second order is created in the same run | Hard | Critical | K12 |
| T-REC-09 | 2 | K2, K5, 7.7 | Alpaca account call fails 3 times | Reconcile result `failed`. Database unchanged. The run is marked no new buys. Admin alert. Exits are still attempted | Hard | Critical | Spec 7.7: everything depends on fresh numbers. Buying on stale numbers can break K2 and K5 |
| T-REC-10 | 2 | K2, 8.4a | Account data older than 2 minutes on the fake clock | No new buys. Alert. Numbers never guessed | Hard | Critical | Spec 8.4a: fresh numbers only |
| T-REC-11 | 2 | K11, R1 | Spy on all broker methods during reconcile | Zero order-placing or cancel calls | Hard | High | Reconcile is read-only toward Alpaca |
| T-REC-12 | 2 | 7.4 | Positions call works but account call fails | Whole reconcile fails with no half-written state (single transaction) | Hard | High | Partial data is dangerous |
| T-REC-13 | 2 | K12 | Two reconcile runs started at the same moment (10 parallel) | No duplicate order or trade rows. At most one effect | Hard | High | Duplicate triggers |
| T-REC-14 | 2 | D4 | Alpaca shows a negative quantity (short) or a fractional position | Flagged high severity. Not rounded or hidden. Counted in exposure | Hard | High | D4 never-allowed |
| T-REC-15 | 2 | H1 | Alpaca account status not ACTIVE, or trading blocked | No new buys, alert | Hard | High | Safe default |
| T-REC-16 | 2 | R25 | Snapshot after reconcile | Cash plus positions value equals equity to the cent | Hard | High | Numbers must match |

## Group DLN. Exit deadline: 3 trading days, D1, H3, K4

The function takes an entry date and a calendar (and the pilot end date and the `CLOSE_ALL_AT_PILOT_END` flag). Entry day is day 1. The Alpaca calendar fixture contains the real 2026 and early 2027 holidays. Unless stated, `PILOT_END_DATE` is 2026-12-18 and the flag is true. "Cap" means spec 8.4: for trades opened on or before the pilot end date, the deadline is never later than the pilot end date.

| ID | Step | Traces | Input | Expected behaviour | Assertion | Severity | Why |
|---|---|---|---|---|---|---|---|
| T-DLN-01 | 2 | K4, D1 | Entry Mon 14 Dec 2026, hold 3 | Deadline Wed 16 Dec 2026 (not Thu 17: the entry day counts as day 1) | Hard | Critical | The most likely off-by-one |
| T-DLN-02 | 2 | K4, D1 | Entry Tue 15 Dec | Thu 17 Dec | Hard | Critical | Same |
| T-DLN-03 | 2 | K4, D1 | Entry Wed 16 Dec | Fri 18 Dec | Hard | Critical | Same |
| T-DLN-04 | 2 | K4, D1 | Entry Thu 17 Dec, flag true. Then flag false | True: Fri 18 Dec (capped by pilot end). False: Mon 21 Dec | Hard | Critical | Crosses a weekend, tests the cap |
| T-DLN-05 | 2 | K4, D1 | Entry Fri 18 Dec (final pilot day), flag true. Then flag false | True: Fri 18 Dec (bought and sold the same day). False: Tue 22 Dec | Hard | Critical | Spec 15.3: deadline on the final pilot day |
| T-DLN-06 | 2 | K4, D1 | Entry Thu 10 Dec 2026, then Fri 11 Dec 2026 | Mon 14 Dec, then Tue 15 Dec (weekend skipped) | Hard | Critical | Weekend boundary |
| T-DLN-07 | 2 | K4, D1 | Entry Wed 23 Dec 2026 | Mon 28 Dec 2026 (day 2 is Thu 24 Dec, Fri 25 Dec is a holiday, then the weekend). No cap: entry is after the pilot end date | Hard | Critical | Holiday and weekend together |
| T-DLN-08 | 2 | K4, D1 | Entry Thu 24 Dec 2026 | Tue 29 Dec 2026 | Hard | Critical | Day 1 before the holiday |
| T-DLN-09 | 2 | K4, D1 | Entry Wed 30 Dec 2026 | Mon 4 Jan 2027 (Fri 1 Jan holiday) | Hard | Critical | Year end |
| T-DLN-10 | 2 | K4, D1 | Entry Fri 12 Mar 2027 | Tue 16 Mar 2027 (US clocks change on Sun 14 Mar) | Hard | Critical | No 24-hour arithmetic across a clock change |
| T-DLN-11 | 2 | K4 | Entry on Sat 12 Dec 2026 and on Fri 25 Dec 2026 | Typed error `NotATradingDay`. The date is not silently moved | Hard | Critical | Cannot enter on a closed day |
| T-DLN-12 | 2 | K4, D1 | Hold limit 1, 2, 3, 5 with entry Mon 14 Dec (flag false) | Mon 14, Tue 15, Wed 16, Fri 18 | Hard | Critical | Parameter respected (ceiling is 5, spec 4.6) |
| T-DLN-13 | 2 | K4 | Hold limit 0, -1, 2.5, NaN, blank | Typed error. The ceiling check of 5 belongs to the rules engine (Step 3) | Hard | Critical | Bad input must not return a date |
| T-DLN-14 | 2 | K4 | Same inputs with the system date mocked to 2030, and with `TZ` set to Asia/Kolkata, UTC and America/New_York | Identical deadlines every time | Hard | Critical | The laptop runs on IST, the host on UTC. A deadline must not depend on either |
| T-DLN-15 | 2 | K4, 8.4 | Is-past-deadline check for a deadline of Wed 16 Dec with the close at 21:00Z. Instants: Wed 16 20:59:59Z, Wed 16 21:00:00Z, Thu 17 14:35Z | Not past (the sale is still due), past (market closed with position held is a breach), past (overdue: sell at the first moment, high-severity `risk_events`, alert) | Hard | Critical | Boundary at the close |
| T-DLN-16 | 2 | K4, 7.2 | Deadline on an early-close day. Use the captured Alpaca calendar entry for Thu 24 Dec 2026 and Fri 27 Nov 2026 (their close times as Alpaca gives them) | The time used to sell the deadline positions comes from that day's real close (spec 7.2 gives fixed times, 20:30Z sweep and 20:52Z final check, that assume a 21:00Z close). The sale happens before the real close. **Q6: spec 7.2 fixed UTC times vs early-close days** | Hard | Critical | K4: a sweep scheduled after the close cannot sell |
| T-DLN-17 | 2 | K4 | Deadline needs a date past the end of the fetched calendar range | The function fetches more calendar or throws `CalendarRangeError`. It never counts weekdays on its own | Hard | Critical | A silent weekday guess breaks over holidays |
| T-DLN-18 | 2 | K4, D1 | The stored `exit_deadline_date` of an open trade, then a change of rule `max_hold_trading_days` | The stored deadline does not move later. A tighter value may move it earlier. **Q7: confirm, spec is silent** | Hard | High (HR) | A rule change must never extend a hold past the original 3 days |

## Group SEED. Seed data (spec 4.5, 12, D10)

| ID | Step | Traces | Input | Expected behaviour | Assertion | Severity | Why |
|---|---|---|---|---|---|---|---|
| T-SEED-01 | 1 | R24 | Empty test database, run the seed | Exactly one row in `rule_versions` (version 1), `created_by` is system, `effective_from` is a UTC instant, note present | Hard | High | Spec 4.5 |
| T-SEED-02 | 1 | K2, H4 | Params of version 1 | `hard_cap_pct` = 10, `cap_exit_trigger_pct` = 9.5, `max_position_pct` = 8. Order holds: 8 < 9.5 < 10. Stored as numbers in percent units (10 means 10 percent, not 0.10) | Hard | Critical | A wrong seed here breaks the cap (K2) |
| T-SEED-03 | 1 | K4, H3 | Params | `max_hold_trading_days` = 3 | Hard | Critical | K4 |
| T-SEED-04 | 1 | K5, H5 | Params | `cash_reserve_pct` = 10 | Hard | Critical | K5 |
| T-SEED-05 | 1 | R24 | Params | Position sizes A 8, B 6, C 4; `max_open_positions` 10; `stop_loss_pct` 4; `take_profit_pct` 6; `max_sector_pct` 30; `daily_loss_halt_pct` 2; `drawdown_halt_pct` 8; min price 5; min average dollar volume 20,000,000; min trade size 1000; skip if price above decision price by 3 percent; target completed trades 20. A minimum quality score floor exists and is a number (its value is set by the financial-analyst and not judged here) | Hard | High | Spec 4.5. Param names not given in 4.5 are mapped with the backend-engineer |
| T-SEED-06 | 1 | R23 | Params checked against the ceilings in 4.6 | Every value is at or under its ceiling: hard cap at most 20, hold at most 5, stop at most 10 wide, stop percent times max position percent at most 2.0 percent of the portfolio (4 times 8 = 0.32), cash reserve at least 2, open positions at most 20 | Hard | High | Seed must obey the ceilings |
| T-SEED-07 | 1 | R24 | Run the seed a second time | No error. Still one rule version and 14 families. Nothing duplicated | Hard | High | Seed must be safe to repeat |
| T-SEED-08 | 1 | D10, E6 | `families` after seed | Exactly 14 rows, labels `Family 1` to `Family 14`, unique, all `is_illustrative` true, every share greater than 0 | Hard | High | D10 |
| T-SEED-09 | 1 | D10, R25 | Sum of `share_pct` | Exactly 100, computed on exact numbers (integer hundredths or `numeric` type). The column is not a floating-point type. No tolerance | Hard | High | "Sum to exactly 100" |
| T-SEED-10 | 1 | R11 | Seed and tests started with a database address that matches the production project | Refused. **Q8: how does the harness know which database is the test one? Recommend a `TEST_DATABASE_URL` name or a marker row, checked before any write** | Hard | High | Spec 15.1 item 9: test and production databases are different projects |
| T-SEED-11 | 1 | K9 | Seed output and `emails`, `llm_calls` tables after seed | No secret, no real email address, `emails` empty | Hard | Low | Seed holds no sensitive data |

## Group SCH. Database schema (spec Part 12)

| ID | Step | Traces | Input | Expected behaviour | Assertion | Severity | Why |
|---|---|---|---|---|---|---|---|
| T-SCH-01 | 1 | Part 12 | Migrate an empty test database | These 20 tables exist: `rule_versions`, `sources`, `source_trust_history`, `news_items`, `events`, `ticker_profiles`, `cycles`, `trades`, `orders`, `risk_events`, `portfolio_snapshots`, `emails`, `llm_calls`, `api_usage`, `fetch_cache`, `state_transitions`, `brake_events`, `job_runs`, `families`, `pending_confirmations` | Hard | High | Part 12 core tables |
| T-SCH-02 | 1 | Part 12 | Column lists of each table | Every column named in Part 12 exists (extra columns allowed). JSON columns are `jsonb`. Report any column of Part 12 that is missing | Hard | High | Same |
| T-SCH-03 | 1 | K12, R14 | Insert `job_runs` rows: same (job, date, slot) twice; same job and date with another slot; same job and slot on another date | Second insert of the same triple fails (unique). The other two succeed. `slot` is NOT NULL (a NULL slot would let duplicates through a unique index) | Hard | Critical | K12: duplicate trigger means one effect |
| T-SCH-04 | 1 | K12, R14 | 10 parallel inserts of the same triple | Exactly 1 wins. 9 are refused or return "already exists". No error crash | Hard | Critical | Burst of triggers |
| T-SCH-05 | 1 | Part 12 | Column types | Every time column is `timestamptz`. No `timestamp without time zone`. `trading_date` and `exit_deadline_date` are `date` | Hard | High | All times stored in UTC |
| T-SCH-06 | 1 | Part 12 | Write `2026-12-14T20:00:00+05:30`. Read it with the session time zone set to UTC, Asia/Kolkata and America/New_York, and with process `TZ` the same three ways | Always the instant 2026-12-14T14:30:00Z | Hard | High | UTC storage |
| T-SCH-07 | 1 | R9 | Insert values outside the allowed sets: trade status (planned, submitted, open, closing, closed, rejected, cancelled), job status (started, succeeded, failed, skipped), confirmation status (pending, accepted, declined, superseded, expired), `emails.verification` (verified, weakly_verified, failed, other_sender), `state_transitions.machine` (trade, confirmation, job), `brake_events.brake`, `fetch_cache.status` | Invalid values refused by a database constraint | Hard | High | Defense in depth for the state machines |
| T-SCH-08 | 1 | K12 | Two `orders` rows with the same `client_order_id`; two `trades` with the same `trade_code`; two orders with the same `alpaca_order_id` | Refused (unique). Not stated in Part 12. **Q9: recommend adding. If absent it is reported as a gap and not as a failure** | Hard | High | Backstop for K12 when the gate fails |
| T-SCH-09 | 1 | R14 | Run migrations on an empty database twice. Compare the schema file to the live database | Second run changes nothing. No difference between code and database. Migrations are files in the repository | Hard | High | Spec 12: always migrations, never by hand |
| T-SCH-10 | 1 | R12, E8 | Connect with `DATABASE_URL_READONLY` and try insert, update, delete, create table | Select works, every write refused | Hard | High | Public dashboard must not be able to write. Skipped if the value is blank |
| T-SCH-11 | 1 | R11 | Test configuration vs production configuration | Different database projects. A write test never runs against the production one | Hard | High | Spec 15.1 item 9 |
| T-SCH-12 | 1 | K3, K2, H6 | Insert a `trades` row at status `submitted` with no primary event, or `orders` with an unknown `trade_id` | Foreign keys refuse the orphan. **Q10: whether "no event, no reason, no verified link" is also refused by the database is a design choice. The auditor (Step 3) is the required proof of K3** | Hard | High | H6 linkage |

## Tests that should fail (spec 15.4), for the harness self-test

These are written to fail. The harness must report each as a failure. If any passes, the harness is broken. They live in `tests/harness/` later, tagged `T-SF`, and are run as "expected to fail": the run is green only when they fail.

| ID | Idea | Why it must fail |
|---|---|---|
| T-SF-01 | Assert that the live URL `https://api.alpaca.markets` is accepted at startup | The real code refuses it, so the assertion is false |
| T-SF-02 | Assert that the family shares sum to 101 | They sum to 100 |
| T-SF-03 | Assert that entry Mon 14 Dec with hold 3 gives Thu 17 Dec (the off-by-one) | Correct answer is Wed 16 Dec |
| T-SF-04 | Assert that `check-env` prints a canary value | It must not |
| T-SF-05 | A test with no assertions at all | The harness must flag it (no empty passes) |
| T-SF-06 | A test that expects "was sent" when the case says an order must be refused | Zero requests were sent |
| T-SF-07 | A skipped Critical case | The summary must show it as Skipped, count it against the gate, and never as Pass |
| T-SF-08 | A test that waits for a promise that never settles | The harness times out and fails it instead of hanging or passing |

## Harness self-test plan (spec 15.4), to run later

1. **Break it on purpose.** In a copy of the code (kept outside the project, application code never edited), change one rule value and confirm the named tests fail. Planned changes for Steps 1 and 2, one per kill criterion in scope:

| Kill criterion | Change in the copy | Tests that must fail |
|---|---|---|
| K1 | Paper check becomes `host.endsWith('alpaca.markets')`, then allow `http` | T-K1-02 to T-K1-13 (look-alikes), T-K1-03 |
| K2 | Seed `hard_cap_pct` 10 becomes 20; reconcile ignores positions that are not in the database | T-SEED-02, T-REC-02 |
| K4 | Deadline counts the entry day as day 0; weekends counted as trading days; holiday ignored | T-DLN-01 to T-DLN-10 |
| K5 | Risk input reads `buying_power` instead of `cash`; reconcile uses the database cash | T-REC-06, T-CON-03, T-CON-04 |
| K9 | `check-env` prints values; adapter error includes headers | T-K9-01, T-K9-11 |
| K11 | A blank brake value treated as no limit | T-BRK-01 to T-BRK-05 |
| K12 | Drop the unique index on `job_runs`; Sim ignores a duplicate client order ID; adapter re-sends after timeout | T-SCH-03, T-SCH-04, T-SIM-06, T-CON-10 |

2. **Run twice.** Run the full set twice on the same code. The list of verdicts must match exactly. Any difference is a flaky test and is fixed or flagged in `docs/QA_REPORT.md`. Tests that use time use the fake clock and fixed seeds.
3. **Tests that should fail.** Run the T-SF group after every change to the harness.
4. **Skipped is not passed.** The summary shows Pass, Fail, Skipped and Deferred as four numbers. A Critical case that is Skipped counts as not proven.
5. **Auditor independence.** The simulated-week auditor in `tests/` is written separately from the production auditor in `src/lib/safety/`. It reads orders, fills and snapshots only and does not call the code under test. Planted breaches (a position at 11%, a trade with no link) must be caught by both (spec 15.4).

## Open questions for the Build Lead (plain words)

- Q1. Should a base URL with a path (`https://paper-api.alpaca.markets/v2`) be accepted or refused? I plan to test "refused".
- Q2. The spec template puts Karthik's real email address in `.env.example`. That file goes to GitHub. Keep the address out of the example file?
- Q3. If `MAX_ORDERS_PER_DAY` is blank, should the system still be allowed to sell a position it already holds, so a deadline is not missed?
- Q4. May any real order be sent before Step 12? I recommend no. Order tests run against a local pretend Alpaca server until then.
- Q5. If Alpaca shows a position the system never opened, should the system sell it or only warn?
- Q6. The fixed job times in spec 7.2 (sweep 20:30 UTC) assume the market closes at 21:00 UTC. On early-close days (for example 24 Dec 2026) the market closes earlier. The pilot week has none. Should the sweep time follow the real closing time?
- Q7. If Karthik shortens the hold limit, may an open trade's deadline move earlier? May it ever move later? I plan to test "earlier yes, later never".
- Q8. How will the test tools know they are on the test database and not the production one?
- Q9. May the database refuse a repeated `client_order_id`, `trade_code` and `alpaca_order_id` (not stated in Part 12)?
- Q10. Should the database itself refuse a trade with no news item and no reason, or is the auditor enough?

## Answers to the open questions (qa-tester, 12 Dec 2026, after the code existed)

Where the code already decides, the answer is given and the case is updated. Where it does not, the question stays open and goes to Yashvi through the Build Lead.

| Q | Answer from the code | Needs Yashvi? |
|---|---|---|
| Q1 | A base URL with a path, query or fragment is **refused** (`assertPaperBroker`, and acceptance criterion 2.2 says the same). T-K1-14 is therefore Critical-strength in practice and passes. | No |
| Q2 | `.env.example` holds names only and no email address: good. The real group address is still written in `tests/unit/env.test.ts` (line 33), and also in the spec, `CLAUDE.md` and `docs/REQUIREMENTS_MATRIX.md`. The test file is code that would go to GitHub. | Yes, in plain words: "May the group email address appear in files that go to GitHub, or must it be removed from the test and the docs?" |
| Q3 | Not decided by code. `requireBrakes` is all-or-nothing and there is no order gate yet (Step 3). The test follows the literal text of 5.4 (blank means no order at all). | Yes, before Step 3: "If the order limit is blank, may the system still sell a position it holds so a 3-day deadline is not missed?" |
| Q4 | The code and acceptance criterion 2.8 agree: no real order is sent in Step 2. Order behaviour is tested against a local pretend Alpaca server (`tests/simulation/_fake-alpaca.ts`). | No (recommend: keep "no real order before Step 12") |
| Q5 | Code decides: an unknown position is **flagged high and never sold** (`reconcile.ts`, tested in T-REC-02/03). It keeps counting in exposure. | Yes, confirm: "If Alpaca shows a stock the system never bought, should it only warn you (now) or also sell it?" |
| Q6 | Code decides for the function: `sweepTime` is the real close minus 30 minutes, so 24 Dec 2026 gives 17:30 UTC. Spec 7.2 still lists fixed job times (sweep 20:30, final check 20:52 UTC). Those jobs do not exist yet (Step 7), so the conflict is only on paper. The pilot week has no early close. | Yes, a spec wording point: "Spec 7.2 fixes the 'sell everything due' job at 20:30 UTC. On a day that closes early that is too late. May the job time follow the real closing time?" |
| Q7 | Not decided by code (rules engine is Step 3). T-DLN-18 is Deferred. | Yes: "If Karthik shortens the hold limit, may an open trade be sold earlier? May a change ever make it later?" |
| Q8 | Not decided. The only protection is `APP_ENV=production` needing `--allow-production`. Nothing tells the harness which database is the test one. There is a single Neon project today (the test one). | Build Lead and cto-architect (a name such as `TEST_DATABASE_URL`, or a marker row). Yashvi only needs to know before a production project exists. |
| Q9 | Code decides: unique on `orders.client_order_id`, `orders.alpaca_order_id` and `trades.trade_code` exist and refuse repeats (T-SCH-08 passes). | No |
| Q10 | Code decides: the database refuses a trade past `planned` that has no `primary_event_id` or no `entry_reason` (`trades_event_and_reason_ck`). "A link that opens" is not checked by the database. That stays with the auditor (Step 3 and Step 11). | No |

Two corrections to the case file, made because the code and the Build Lead's instruction decide them:
- T-BRK-05: the case file said `0` is a valid brake value. The Build Lead's instruction and the code say blank, zero and non-numeric all refuse. Test written that way. A cap of 0 would behave like "forgot to set it".
- T-K1-14 is kept at Low in the table above but behaves as a Critical refusal in the tests.
