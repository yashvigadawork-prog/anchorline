# AI cost model (spec Part 14, 7.5 item 3)

Owner: ai-engineer. Written 13 Dec 2026. **The brake values at the end are a PROPOSAL for Yashvi to confirm.**

## Prices used (official page, read 13 Dec 2026)
Source: https://ai.google.dev/gemini-api/docs/pricing (Standard, paid tier, USD per 1 million tokens). Thinking tokens are billed as output and count inside `maxOutputTokens` (https://ai.google.dev/gemini-api/docs/thinking).

| Role | Model | Input | Output |
|---|---|---|---|
| Fast (Prompts A, C, D, E) | `gemini-3.5-flash-lite` | $0.30 | $2.50 |
| Smart (Prompts B, F, G) | `gemini-4-hydrogen` | $1.50 | $7.50 |

- The shared college key is treated as **unpaid** (free of charge). So real spend is probably $0; every figure here is an **estimate at the paid price** (decision D11). The caps still matter: they stop a runaway loop and keep us inside the shared quota.
- Price table in code: `src/lib/llm/pricing.ts` (`PRICING_SOURCE_DATE`). A model not in the table is refused (no guessing).
- Live smoke on 13 Dec: a tiny call cost about $0.0001 (fast, 42 in / 30 out) and $0.0013 (smart, 300 in / 117 out incl. thinking).

## Volume per trading day (caps from docs/ARCHITECTURE.md section 7)

| Call | Model | Per day | Tokens in / out (expected) | Max output tokens (proposal) |
|---|---|---|---|---|
| A Extract, 1 per news item | fast | 120 items (cap) | 3,000 / 300 | 600 |
| B Decide, once per cycle | smart | 1 | 8,000 / 3,000 (thinking on) | 8,192 |
| C Compliance | fast | 1 | 3,000 / 1,000 | 2,048 |
| D Report narrative | fast | 1 | 4,000 / 1,500 | 3,072 |
| E Email analysis | fast | 3 expected, 10 worst | 1,500 / 500 | 1,024 |
| F/G Reply and challenge judge | smart | 3 expected, 10 worst | 2,000 / 2,000 | 4,096 |
| Adverse-news extraction in `monitor` | fast | 20 expected, 250 worst (25 runs x 10) | 3,000 / 300 | 600 |

Extract input = system prompt plus article capped at about 2,000 tokens (Part 9.7). I keep 120 items and 15 deep candidates per cycle as proposed in ARCHITECTURE section 7: the cost is small.

## Cost per trading day

| Call | Expected | Worst (every call at max output, every call repaired once) |
|---|---|---|
| A Extract (120) | $0.20 | $0.59 |
| B Decide | $0.035 | $0.15 |
| C Compliance | $0.003 | $0.013 |
| D Report | $0.005 | $0.018 |
| E + F/G Emails | $0.06 | $0.76 |
| Monitor extraction | $0.03 | $1.23 |
| Retries, timeouts (10% expected) | $0.03 | included |
| **Total per day** | **about $0.37** | **about $2.76** |

- 429 and 5xx answers cost nothing (no tokens). A timeout is charged at its worst case, because it may still be billed.
- Extreme case not covered by the daily cap: every fast call falls back to the smart model all day (about $8). The daily cap stops this; exits still run and the report uses the plain template.

## Pilot total
About 10 days of AI use (test days, 14 to 18 Dec, wrap-up). Expected about $3.70. Five trading days at the realistic worst: about $13.80.

## PROPOSAL: brake values (for Yashvi to confirm)

| Brake | Proposal | Working |
|---|---|---|
| `AI_DAILY_BUDGET_USD` | **4.00** | Realistic worst $2.76 plus about 45% room; about 10 times the expected day |
| `AI_TOTAL_BUDGET_USD` | **20.00** | 5 trading days at $4; about 5 times the expected pilot total |
| `MAX_LLM_CALLS_PER_RUN` | **300** | A `decide` cycle needs 122 calls (120 + B + C). Every try counts, retries and repairs included: 122 + 122 repairs = 244, plus room. A loop stops at 300 |
| `MAX_ORDERS_PER_DAY` | 100 | Already decided (decision C) |

## How the caps work (code: `src/lib/llm/client.ts`)
- Before every try, the client adds up today's (UTC day) and all-time spend from `llm_calls`, adds the worst case of this try (input estimated at 3 characters per token, plus `maxOutputTokens`, at list price) and refuses if a cap could be crossed. Calls in flight are reserved, so parallel calls cannot overshoot together.
- A blank or invalid brake refuses every AI call (decision B). The caller gets `reason: "budget"` or `"call_cap"` and builds the no-AI report; exits are unaffected.
- Gemini's own spending limit (7.5 item 3, Part 14): we cannot set it, because nobody on the build can sign in to the shared key's account.
