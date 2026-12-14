# Step 3 execution plan (for Yashvi's approval; nothing below has started)

Spec Part 3.4 Step 3: trading policy document, rules engine (risk checks, rule versions), the single order gate and order breaker (7.5), state machines (7.6), with tests. Agent order (17.5): financial-analyst -> backend-engineer -> qa-tester -> security-reviewer. cto-architect reviews before you see it; product-manager updates the matrix.

## 0. Close Steps 1 and 2 first (needs your OK: it reopens approved work)
Real defects and loose ends from `docs/RETROSPECTIVE.md`. One owner each, fixed in this order, each re-tested:
| Item | Owner |
|---|---|
| Brake parser accepts `0x10`, `0o7`, `0b11` (12 failing tests): diagnose, then fix | cto-architect (owns config) |
| 7 test files fail type-check, so the build fails | qa-tester |
| `seed.ts` uses `new Date()` directly | backend-engineer |
| Real group address in `tests/unit/env.test.ts` | cto-architect |
| Reconcile tests T-REC-04/05/07: decide which belong to Step 3 (mark Deferred) and diagnose T-REC-07 | backend-engineer + qa-tester |
| T-REC-01 timeout (test setting only) | qa-tester |
| Apply the database tables to your Neon test project and seed it; read-only checks of the Alpaca and Gemini keys (no orders) | backend-engineer |
| Finish QA tables, cto-architect review, commit | qa-tester, cto-architect, Build Lead |

## 1. Definition of Ready for Step 3 (my check)
| Need | State |
|---|---|
| Spec Parts 7.4 to 7.7, 8.3, 8.4, 8.4a, 12 read | Done |
| Earlier work inspected | Done (retrospective). Not yet closed (section 0) |
| Interfaces: `BrokerAdapter`, `GatedOrder`, errors, retry, schema | Exist and are tested |
| Gate G1 to G9, breaker, state tables | Designed in `docs/ARCHITECTURE.md` sections 4 and 5; become frozen code types in step 1b |
| **Decisions only you can make** | **Open: see section 6. Gate and breaker code is NO-GO until A to D are answered** |

## 2. Sequence and ownership (one owner per file)
| # | Agent | Delivers | Owns |
|---|---|---|---|
| a | cto-architect | Frozen Step 3 types: gate input and refusal reasons, breaker, `transition()` for the three state machines, risk-check input and output, rule-version loader. No behaviour yet | `src/lib/safety/types`, `src/lib/state/types`, `src/lib/rules/types`, `docs/ARCHITECTURE.md` |
| b | financial-analyst | `docs/TRADING_POLICY.md`: reason for every number, the 13 checks of 8.3 in order, worked examples with exact expected results (these become test data), cap protection numbers, how pending orders count | `docs/TRADING_POLICY.md` |
| c | backend-engineer | Risk engine, rule versions, order gate, order breaker, state machines and audit rows, cap protection, using the frozen types and the policy examples | `src/lib/risk/`, `src/lib/rules/`, `src/lib/safety/order-gate*`, `src/lib/state/` |
| d | qa-tester | Independent tests (below), mutation checks, QA report | `tests/`, `docs/QA_REPORT.md` |
| e | security-reviewer | Checks the gate cannot be bypassed and no secret leaks | review notes only |
| f | cto-architect, product-manager | Step review; matrix update | docs only |

Steps a and b can run together (different files, no shared dependency). c starts after both. d starts after c's handoff. No agent runs the full suite while another is editing.

## 3. Likely failure points (to design against)
- Any code path that sends an order without the gate. Search test: only the gate calls the order function.
- Using buying power instead of cash (Alpaca paper has margin).
- Pending orders not counted in the 8% and 10% checks; stale data (older than 2 minutes) not blocking buys.
- Reused client order ID; state change and audit row not written together.
- Brake values blank or odd, and what happens to closing sells then (decision B and C).
- Neon driver behaviour for transactions: tested only on local Postgres so far, so Step 3 must run on your Neon test database too.

## 4. First-pass verification (builders, before handoff)
`tsc --noEmit`, lint, focused tests for each check, each gate refusal and each illegal state move, run against local Postgres and the Neon test database. Builder ticks every acceptance criterion in `docs/ACCEPTANCE_CRITERIA.md` (product-manager writes the Step 3 list first).

## 5. Independent QA
Each of the 13 risk checks allowed and refused. Each gate rule refused (live URL look-alikes, trading off, dry run, wrong trade state, reused ID, breaker). Breaker trips. Illegal state moves refused and logged. All cap-protection proof cases of 8.4a (gap up, falling account value, pending orders, stale data, failed sell). Mutation checks on the gate (K1, K2 type) on a throwaway copy. Regression: Steps 1 and 2 suites at the gate. Targeted reruns after each fix; full suite once at the step gate.

## 6. Decisions A to D: ANSWERED by Yashvi on 13 Dec 2026 (all four as recommended). Recorded in CLAUDE.md. Only D still needs worked examples shown to her before the gate is built
| | Question | My recommendation | Changes spec wording? |
|---|---|---|---|
| A | When trading is switched off, should selling to close positions still work? (7.4 says yes, 7.5 says no orders) | Yes: only buys stop | Yes |
| B | If a brake number is blank, should closing sells still go out? | Yes: only new buys and AI stop | Yes |
| C | Daily order limit `MAX_ORDERS_PER_DAY` | 100 (worst legal day is 80 orders, plus room for retries) | No |
| D | The cap-protection sell trigger when a raised cap (up to 10%) is set by an email change | Always 0.5 points below the cap in force | Yes |

Rough time (not a promise): section 0 about 30 to 45 minutes; Step 3 about 1.5 to 2 hours.
