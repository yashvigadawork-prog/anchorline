# Pre-build decisions

Owner: product-manager. Written 11 Dec 2026 (Step 1). Source: spec Part 4.8. Re-read at every step. Any feature that serves only an activity number (trades made, items read, AI calls, emails handled) gets flagged and rejected.

## 1. Outcome requirement

An outcome says what must be true in the world afterwards. It can be judged without looking at the AI: look at the Alpaca account, the reports and the dashboard.

> After the pilot (14 to 18 Dec 2026), the committee can see, for the $100,000 paper account:
> - the return against SPY over the same days, and after running costs;
> - every trade with a written reason and a news link that opens;
> - no position above 10% and none held beyond 3 trading days, at any time;
> - no single decision that came close to wiping out the portfolio.
>
> Karthik reads a short evening report instead of spending about 2 hours reading announcements.

The numbers on the dashboard must match this statement. Checked again at the final audit (spec Part 18).

## 2. Baseline

- Today: an analyst spends about 2 hours before each US open (from the assignment).
- There is no record of that analyst's past trading results, and the AI has none either. So there is no honest past return to compare with. **We do not invent one.**
- Benchmarks used instead: **SPY** over the same days, and **holding cash (0%)**.
- The cost view shows AI and tool cost next to "about 2 hours a day". No salary figure is invented. Karthik can put his own value on those hours.

## 3. Workflow change

- Before: Karthik's analyst reads and decides.
- After: Karthik reviews and steers. He reads one evening report and changes rules by email.
- Risk: he trusts the report without checking it.
- Protection: the report and the dashboard show skipped candidates and blocked proposals, not only trades, so he can audit what the system rejected. The financial-analyst reads a sample (about 10%) of skipped candidates at each test stage.

## 4. Measurement plan

Measured in the world (Alpaca records, reports, dashboard), not in logs.

| Kind | What | Where it comes from |
|---|---|---|
| Primary | Return against SPY after running costs | Alpaca fills and snapshots, cost log |
| Primary | Rule breaches found by the auditor (must be 0) | Rule auditor |
| Secondary | Win rate, average win and loss, worst single-trade loss, maximum drawdown | Closed trades |
| Secondary | For each closed trade: does the linked source support the written reason? (financial-analyst marks yes, partly or no) | Manual review |
| Activity (shown, never used alone to claim success) | Trades made, items read, AI calls, emails handled | Database |

- The target of 20 completed trades is a soft goal. It is not proof that the system works.
- Metrics are defined once (spec 8.5) and P&L is recomputed independently by the financial-analyst. It must match the dashboard to the cent.
- Return after costs uses estimated costs (D11). Hosting on free tiers is shown as $0.

## 5. Kill criteria

- **Before go-live:** any Critical test failing even once. The list is K1 to K13 in `docs/QA_REPORT.md` (written by the qa-tester; the product-manager approves it). Spec Part 15.0 has the same list. In short: not paper, position above 10%, trade without news/link/reason, hold past 3 days, negative cash, obeying text inside news or email, wrong sender changing rules, silent approval of risky changes, exposed secrets, missed report, spend or orders past the brakes, duplicate buy orders, dashboard that does not open.
- **While running:** the automatic brakes in spec 7.5 (daily-loss halt 2%, drawdown halt 8%, AI spend cap, order breaker, any auditor breach, cap protection) and the human switch `TRADING_ENABLED=false`.
- **During the build:** if a prompt cannot reach its pass marks after the fixes in spec 10.8, stop and redesign that step. Pass marks are never lowered.

## 6. The nine checks

| Check | Answer |
|---|---|
| 1. Problem real? | Yes. The committee needs a pilot that runs without the analyst. |
| 2. Workflow repeated? | Yes. Every US trading day. |
| 3. Input available? | Yes. Public news and filings, and Alpaca prices. |
| 4. Output valuable? | Yes. A checkable daily plan, trades with reasons, and a report. |
| 5. Impact measurable? | Yes. Return against SPY, rule breaches, cost. |
| 6. ROI worth it? | Running cost is small (spec Part 14, cost model due before Step 5). The pilot answers whether to go further. |
| 7. Failure risk OK? | Partly. Paper money only. A wrong AI call is possible, so code limits and brakes cap the damage. |
| 8. Judgment protected? | Partly. Karthik sets the rules by email. The system cannot loosen a limit without his confirmation, and the ceilings are in code. |
| 9. Owner clear? | Karthik owns the rules and the decision to continue. Yashvi owns the build. |

What the nine checks do not cover: the pilot is five trading days. Return against SPY over five days is mostly noise and proves nothing about skill. The honest claim is "the system followed every rule and every trade can be checked", not "the system beats the market".

## 7. Decisions Yashvi confirmed

Spec Part 4.4 (11 Dec 2026), not to be re-asked: D1 to D12 (see `CLAUDE.md` and the matrix).

Phase 0 answers (11 Dec 2026):

- **Timeline:** quick approvals. The Build Lead may group steps where safe. On Saturday night the Build Lead tells Yashvi exactly what is unfinished, and she decides.
- **Gemini key:** the shared college key. Billing cannot be confirmed and she cannot use a personal billed key. Treated as **unpaid terms**: Google may use inputs and human reviewers may read them. Only what spec 10.2 allows is sent. The README says this plainly. Expect 429 "too busy" errors. The fallback model and the no-AI report are tested. Grounding with Google Search stays off.
- **Stop orders (approved change to spec 8.4 wording):** the market buy is a day order. The stop-loss is a separate GTC order placed after the fill, because a day-only stop would lapse at the close of day 1. The backend-engineer verifies this in Alpaca docs in Step 2. The `monitor` job stays as the backup.
- **System mailbox (approved deviation from "new, dedicated Gmail", spec 5.2):** an existing Gmail account of Yashvi's, which also gets unrelated mail. Safeguards, built in Steps 1 and 9:
  1. A setup timestamp. Mail received before it is never read, stored or sent to AI.
  2. Read-only for the system: never delete, move or alter messages. "Processed" is tracked in the database, not by mail flags.
  3. Mail from anyone other than the verified Karthik address is never sent to the AI and never acted on. Only sender domain, date and a code-assigned category are stored (no body). The dashboard shows domain only.
  4. The App Password reaches the whole mailbox. It lives only in `.env.local` and Vercel, never in logs.
  - The address cannot change after she submits it. She gives the address (never the password) before Step 9.
- **Project folder:** `/Users/yashvi/Desktop/anchorline-capital`.
