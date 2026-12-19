# Anchorline Capital: News-Driven Pilot

An automated US-stock **paper trading** system (Alpaca paper account only, no real money). It reads company news, proposes trades with a written reason and a news link, checks them against fixed rules in code, and shows the results on a public dashboard.

**Live dashboard:** https://anchorline-orcin.vercel.app
(three views: Overview, Karthik, and a view for each of 14 illustrative families)

Pilot window: 17 to 23 December 2026 (five trading days: 17, 18, 21, 22, 23; the market is closed on 19 and 20 December). The original window of 14 to 18 December was moved because the submission date moved; no trade was placed on 14 to 16 December. Every position is held for at most 2 trading days (stricter than the 3-day rule) and everything is sold by the close on 23 December.

## What it does each trading day
| Time (UTC) | Job | What happens |
|---|---|---|
| every 5 min | email-intake | Reads new mail; only the verified sender can request rule changes |
| 12:30 | decide | Reads news and saves a plan, with reasons and links |
| 16:30 and 18:00 (optional) | decide-intraday | In-session planning rounds, off unless `INTRADAY_ROUNDS` is set. Each reads only news that arrived since the last round and plans with the same stages and rules |
| 13:30 | send-report | Emails the daily report before the US market opens, quiet days included |
| 14:35 | execute | Re-checks every rule at the live price, then sends paper orders and stop-losses |
| 14:45, then every 15 min | monitor | Watches open positions and sells when a rule says so |
| 20:30 to 21:15 | sweep, final-check, postclose | End-of-day sales, checks and learning |

Evening plans can buy from 5 minutes to 2 hours after the open. A plan made in an in-session round can buy until 90 minutes before the close, and goes stale 2 hours after it was made. Every other check is unchanged. A new round does not start in the last 2 hours of the session (3 hours on 18 December, the last day).

The jobs are web endpoints on Vercel, protected by a secret and started by cron-job.org.

## The AI proposes, code decides
- The AI only fills in forms and proposes. Every order goes through one order gate.
- News, web pages and emails are treated as untrusted data, never as instructions.
- The code refuses to start if the Alpaca address is not the paper one.

## Main safety rules (starting values)
- No stock above 10% of the portfolio; a new buy is at most 8%, and a position reaching 9.5% is sold.
- Sold within 3 trading days. Stop-loss 4% below the buy price; profit taken at 6%.
- At least 10% kept in cash, at most 10 open positions, at most 30% in one sector.
- A buy is cancelled if the price has risen more than 3% since the decision.
- A 2% daily loss or an 8% fall from the peak stops new buys.

## Learning from closed trades
When a trade closes, the trust score of the news source behind it moves up or down, compared with the wider market (SPY). Code does this, not the AI, and it cannot change the safety limits.

## Where things stand (17 December 2026)
- The system runs online. No trade has completed yet: the one candidate on 16 December was cancelled because its price had risen more than 3% before the order.
- With no closed trade yet, the learning step has had nothing to learn from.
- Since 16 December, daily reports go to the report address for the group, not a test address.
- Automated tests cover the rules using simulated broker, AI and email. A simulated week (14 to 18 December, with and without in-session rounds) passes. The real-AI quality evaluation (72 written cases, including prompt-injection attempts) passed every case on 17 December.
- Not yet run: a live end-to-end email rule change from the verified sender, and any in-session round on the live system.
- SEC 8-K filings are read in full (item codes and press release text) so they can become news events; routine filings are dropped in code.
- Known limit of the Karthik check: the system obeys only mail whose From line is exactly the configured Karthik address and which passes the sender authentication checks. The operator could not send a test mail from that address, so this path is proven in tests only. If mail reaches the system through a group that rewrites the From line, it is ignored by design.

## Plain statement about the AI service
The Gemini key is a shared college key. Its billing status cannot be confirmed, so it is treated as **unpaid terms**: Google may use what we send, and people at Google may read it. We therefore send only news text, company names, tickers and rule wording, never keys, account numbers, full email addresses or personal details. Google Search grounding is off. When the service is busy the system uses a fallback model, and if that also fails the report still goes out without AI help.

## Run it on your computer
1. Copy `.env.example` to `.env.local` and fill it in (never commit it).
2. `npm install`, then `npm run db:migrate`, `npm run db:seed`, `npm run db:floor`, `npm run check-env`.
3. `npm run dev` for the dashboard, `npm run dev:scheduler` to run the jobs on the real clock.
4. Checks: `npm test`, `npm run lint`, `npm run evals`, `npm run check-live`, `npm run check-mail`.

More detail: [architecture](docs/ARCHITECTURE.md), [trading policy](docs/TRADING_POLICY.md), [cost model](docs/COST_MODEL.md), [verified facts](docs/VERIFIED_FACTS.md).
