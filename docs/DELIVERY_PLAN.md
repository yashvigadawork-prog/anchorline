# Scope audit and delivery plan (13 Dec 2026, for Yashvi's approval)

Spec stays the source of truth. Classes: **A** assignment functionality, **B** safety and reliability, **C** useful but simplifiable, **D** optional. "Needs OK" means a spec requirement would change.

## 1. Where Steps 1 and 2 really are (checked read-only, 09:37 IST 13 Dec)
- QA is in its mutation checks (a test run was live in a throwaway copy while I looked). Its report tables are still empty, so there is no verdict yet.
- My last full run: lint clean, `tsc` clean, build passes, 793 pass, 1 deferred to Step 3.
- Nothing committed yet. I will commit as soon as QA gives a verdict and its defects are closed. I will not rerun the full suite if nothing changed.

## 2. Scope audit, Steps 3 to 13
| Step | Feature | Class | Verdict |
|---|---|---|---|
| 3 | Trading policy, rule versions, risk checks, order gate, order breaker, three state machines | A/B | Keep all. Policy and interface freeze already written |
| 3 | New tables `order_sends` and `job_locks` (architect proposal) | C | **Drop.** Use the existing `orders` table (send count) and `job_runs` (unique row per job, date, slot). Same safety, two fewer tables |
| 3 | Confirmation state machine | B | Build in Step 9, where it is used |
| 4 | News sources chain, link check, de-duplication, evidence checks, fetching rules | A/B | Keep. Exa stays off (optional) |
| 4 | $20M liquidity floor measured on IEX data | B | Problem: would block almost every stock. Needs a check of Alpaca daily bars (consolidated feed) |
| 5 | Gemini client, cost log, spend cap, fallback model | A/B | Keep |
| 5 | Prompts and the decision-point eval table, adversarial cases | B | Keep, no cut (your rule) |
| 5 | **Langfuse tracing** | C/D | **Needs OK:** defer. `llm_calls` already records every call and cost, which is what the assessor sees |
| 6 | Daily decision cycle in DRY_RUN | A | Keep |
| 7 | Orders, retry table, stops, monitor, forced exits, final-day exit | A/B | Keep |
| 8 | Learning loop (H10) | A | Keep, simplest formula in spec 9.5 |
| 9 | Daily report email, quiet days (H8) | A | Keep |
| 9 | Karthik email: sender checks, tiers, confirmation, reminders, challenge rounds | A/B | Keep. It is already decided (D5, D8). Not touching it |
| 9 | Mail from anyone else: store domain only | B | Keep, already designed |
| 10 | Three views (H11), cost view, trade reasons and links | A | Keep |
| 10 | 14 family pages | C | **Simplify, no spec change:** one page template used 14 times, not 14 builds |
| 10 | Charts | C | Equity line and positions table only |
| 11 | Simulated week, chaos and burst tests, harness self-tests, brake tests | B | Keep. Mutation checks only for the kill criteria each step touches (Steps 1 and 2 done) |
| 11 | RUNBOOK and plain docs | C | Keep short; reuse existing docs |
| 12 | Live rehearsal with small paper orders | B | Keep. Needs the US market open |
| 13 | Deploy, scheduler, production checks | A | Keep, only after you say "final" |
| all | Separate agent for matrix updates, acceptance-criteria file per step | C | **Drop the extra runs.** I update the matrix myself in about 5 minutes; acceptance criteria go into the step plan |

Biggest time savers: parallel streams (section 3), no extra tables, no per-step acceptance document, no per-step matrix agent, one family page template, Langfuse deferred. None of them touches a hard rule, a brake, a kill criterion or a test threshold.

## 3. Critical path and parallel streams
Files do not overlap between streams. Only the backend-engineer edits `src/lib/db/schema.ts`; others ask me for columns.
| Stream | Work | Starts | Needs |
|---|---|---|---|
| A safety and execution | 3 (state, risk, gate) then 7 (orders, stops, monitor, exits) then 8 (learning) | after Steps 1-2 commit | Frozen interfaces (done) |
| B news and AI | 4 (news), 5 (Gemini, prompts, evals), then 6 (decision cycle in DRY_RUN) | now | Interfaces and seed (done). Step 6 needs Step 3 |
| C email | 9 (report, inbox, confirmation) | now for sending and reading; rule changes after Step 3 | Rule engine from Step 3 |
| D dashboard | 10 (UX spec, frontend, review) | now, on seeded and simulated data | Read-only database role |
Critical path: 3 -> (6 and 7 together) -> 8 -> 11 -> 12 -> 13.

## 4. Estimates (agent working time / elapsed; basis: broker layer 16 min, database 5 min, interfaces 7 min, policy 9 min, QA runs 20 to 30 min)
| Task | Build | QA / review | Elapsed | Main uncertainty |
|---|---|---|---|---|
| Close Steps 1-2 (QA verdict, commit) | 0 | 10 to 20 min | 20 to 30 min | Surviving mutations |
| 3 safety foundation | 45 to 60 (two backend agents then gate) | QA 30 to 35, security 12 | 1.75 to 2 h | Gate bugs found late |
| 4 news | 60 | 25 | 1.5 h | Free-plan limits, IEX liquidity question |
| 5 Gemini and prompts | 70 | evals 45, review 10 | 2 to 2.25 h | Shared-key 429s |
| 6 decision cycle | 50 | 25 | 1.5 h (with 7) | Needs 3, 4, 5 |
| 7 orders and exits | 50 | 30, security 12 | 1.5 to 1.75 h (with 6) | Real Alpaca behaviour in Step 12 |
| 8 learning | 35 | 15 | 1 h | Needs closed trades from the sim |
| 9 email | 90 | security 15, QA 40 | 2.5 h | Gmail sender checks on a real mail |
| 10 dashboard | 90 | review 10, QA 25 | 2.25 h | Real data shapes |
| 11 full verification | 60 | 60, security 20, docs 30 | 2 to 2.5 h | Anything found late |
| 12 rehearsal | | with you | 1 to 1.5 h, market hours | Market open only |
| 13 deploy (after "final") | | | 1 to 1.5 h | Vercel and cron-job.org setup by you |
Adding the parallel streams: Milestone 5 about **8 to 10 hours of elapsed work**, about **10 to 14 hours** with rework and review waits. The sequential total would be 18 to 21 hours. Starting about 10:30 IST Sunday that puts Milestone 5 between Sunday evening and Monday midday IST.

## 5. Milestone forecast (IST, from the 13 Dec start)
| Milestone | Earliest credible |
|---|---|
| 1 Steps 1-2 verified and committed | Sun midday |
| 2 Safe trading foundation (3) | Sun afternoon to evening |
| 3 End-to-end in simulation (4 to 7) | Sun night |
| 4 Pilot operations (8, 9, 10) | Sun night to Mon morning |
| 5 Full verification (11) | Mon midday |
| 6 Rehearsal (12) then "final" and deploy (13) | Mon 20:00 IST onward (US market 20:00 to 02:30 IST) |
First live decision would then be Tuesday 15 Dec, 18:00 IST. Submission Wednesday 16 Dec.

## 6. Steps 6 to 9 build order (cto-architect, 13 Dec 2026; interfaces in ARCHITECTURE.md section 14)
Each step is still shown to Yashvi and approved on its own (no grouping). Building in parallel only means the next step's code is ready when she approves it. Minutes are agent working time, based on past runs (broker layer 16, interfaces 7, policy 9, QA 20 to 30); unsure by about plus or minus 30%.

| Wave | Agent | Builds | Min | Can start |
|---|---|---|---|---|
| 0 | every builder | Stubs of its own exported signatures (ARCH 14, E8) | 5 | now |
| 0 | backend-engineer A | Migration 0004 (ARCH 14.1), `getDailyBars` (Alpaca + Sim), five handler stubs | 20 | now |
| 0 | backend-engineer B | Job runtime: context, registry, runner, lease (no new table), catchup, alerts queue, route `POST /api/jobs/[name]` (202 then `after()`) | 30 | now |
| 0 | devops-release-engineer | `npm run job`, `npm run dev:scheduler` | 10 | now |
| 0 | financial-analyst | TRADING_POLICY: quant score and pace, priced-in threshold, daily-loss base equity, learning step with SPY adjustment | 15 | now |
| 1 (Step 6) | ai-engineer | Pipeline: collect, extract, score, shortlist, propose, adverse-news rule | 50 | after wave 0 compiles |
| 1 (Step 6) | backend-engineer B | `risk/plan.ts`, decide handler (stage ratchet), send-report skeleton with `buildDailyReport` | 40 | same |
| 1 (Step 7) | backend-engineer A | `trading.ts` (halts, exit scan, stops, entries, snapshot), `settle.ts`, auditor, five handlers | 60 | same |
| 1b | qa-tester | Step 6 tests and one DRY_RUN day on simulation; cto-architect review | 25 + 10 | after Step 6 build |
| 2 (Step 9) | backend-engineer B | Email: SimMailer, sender check, intake, confirmation and timers, templates, report and wrap-up, Gmail mailer | 60 | after Step 6 build |
| 2 (Step 8) | ai-engineer | `learning/trust.ts` | 20 | after financial-analyst wave 0 |
| 2 | qa-tester | Step 7 tests (full simulated day, brakes, exits with trading off) | 30 | after Step 7 build |
| 3 | qa-tester, security-reviewer, cto-architect | Step 8 tests 15; Step 9 tests 30; security review of email 15; reviews 10 each | 70 | after each build |

Elapsed estimate if nothing goes wrong: wave 0 about 30 min, wave 1 about 60, then Steps 6 and 7 checks (35) overlap with Step 9 building (60), then Steps 8 and 9 checks (about 45). **About 3.5 to 4.5 hours of work, plus Yashvi's approval waits and fixes.** Biggest risks: scoring formula late, Gemini 429s on the shared key, fixes after QA.
Before the real mailbox (Step 9): Build Lead approves installing `nodemailer`, `imapflow`, `mailparser` in the project (not global); Yashvi puts the mailbox address and App Password in `.env.local` herself; questions Y1 to Y4 (ARCH 14.11) answered.
