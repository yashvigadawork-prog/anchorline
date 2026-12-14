# Test cases: format and ID scheme

Owner: qa-tester. Source: spec Part 15.3. This folder holds the test table as DATA. No code lives here. Test code (written later, under `tests/`) must point back to a case ID in its test name, for example `[T-K1-04] refuses look-alike host`. A case with no test is "Not written". A test with no case is not allowed.

## One row per case

Each case is one table row with these fields:

| Field | Meaning |
|---|---|
| ID | `T-<GROUP>-<NN>`. See below. Never reused, never renumbered. A removed case stays listed as "Withdrawn" with a reason. |
| Step | The build step from which the case can run (spec 3.4). A case marked a later step is written now but reported as "Deferred", never as "Pass". |
| Traces | What the case protects: kill criteria (K1 to K13), hard rules (H1 to H11), decisions (D1 to D12), requirements (R-numbers in `docs/REQUIREMENTS_MATRIX.md`), spec part numbers. |
| Input | The exact situation: an env value, a clock time, a market state, a database state, an email, a news item. |
| Expected behaviour | What must happen, in plain words, with concrete values. The expected value was checked against the spec text, not against what the code does. |
| Assertion | `Hard` (code can check it: a value, a status, a row count, "no request was sent") or `Soft` (needs judgment, run by the separate judge subagent). Prefer Hard. Every case in Steps 1 and 2 is Hard. |
| Severity | See below. |
| Why this severity | One short reason tied to a K-ID or H-ID. |

## ID groups

| Group | Meaning |
|---|---|
| `T-K1-nn` ... `T-K13-nn` | The main proof of that kill criterion (for example `T-K1-04`) |
| `T-BRK-nn` | Brake values and switches (spec 5.4, 7.5, R10) |
| `T-SIM-nn` | SimBroker behaviour (spec 6.2, 7.3) |
| `T-CON-nn` | BrokerAdapter contract: same behaviour for SimBroker and AlpacaBroker (spec 15.1 item 2) |
| `T-CLK-nn` | Market clock, calendar, time zones |
| `T-REC-nn` | Reconcile with Alpaca (spec 7.4) |
| `T-DLN-nn` | Exit deadline, 3-trading-day counting (D1, H3) |
| `T-SEED-nn` | Seed data: rule version 1, families |
| `T-SCH-nn` | Database schema (spec Part 12) |
| `T-SF-nn` | Tests written to fail, used to check the harness (spec 15.4) |
| Later steps add `T-A-nn` (extractor), `T-EML-nn` (email), `T-INJ-nn` (injection), `T-RSK-nn` (risk engine), and so on. |

## Severity (spec 15.3)

- **Critical**: the case maps to a kill criterion K1 to K13. One failure blocks release. Not weighed against a pass rate.
- **High**: counts against the pass-rate threshold (at least 95% at go-live). Written "High (HR)" when the case is tied to a hard rule H1 to H11: those must pass 100%.
- **Low**: logged and reviewed, never blocks.
- A "must" layer (risk engine, simulated week, email, chaos, brake and harness tests, prompt evals) that fails blocks approval of the step in which it is due.

## Rules for writing cases

1. Boundaries first: the value at the edge, one step inside and one step outside.
2. Every refusal case needs a **positive control** (the same path with a valid input succeeds). Otherwise "refuse everything" would pass.
3. A case may enter only through a real entry point (job request, incoming email, public function). It may not write into the database a state the system could never reach itself.
4. Fake secrets use the pattern `CANARY-<random>-<name>` so a leak can be found by search. A real secret never appears in a case, a fixture or a result file.
5. Time comes from the fake clock. Real dates in 2026 and 2027 are checked against a calendar fixture captured from Alpaca (with the capture date) and not typed by hand.
6. A case that cannot run (no keys, market closed, feature not built) is reported **Skipped** or **Deferred** with the reason. Skipped is never counted as Pass. A skipped Critical case blocks release.
7. When a bug is found, add a case. Never edit an expected result to match the code. If the spec seems wrong, raise it with the Build Lead.
8. Soft cases (later steps) are judged by the separate Claude Code subagent. A random 5% to 10% (at least 10) of judged cases get the blind AI cross-check by the Build Lead. Disagreements are logged in `docs/QA_REPORT.md`.

## Status values used in `docs/QA_REPORT.md`

Not written, Written (not run), Pass, Fail, Skipped (reason), Deferred (step), Withdrawn.
