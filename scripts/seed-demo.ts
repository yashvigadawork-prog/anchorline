// DEMO DATA for looking at the dashboard before real trades exist. Local TEST database only (APP_ENV=local).
//   npx tsx scripts/seed-demo.ts            normal demo (replaces earlier demo rows)
//   npx tsx scripts/seed-demo.ts --halt     also an active safety brake
//   npx tsx scripts/seed-demo.ts --stale    newest snapshot 30 hours old
//   npx tsx scripts/seed-demo.ts --quiet    newest planning run made no trade
//   npx tsx scripts/seed-demo.ts --remove   empties every pilot table (back to the "no trades yet" state)
// Demo rows are recognisable: trade codes DEMO-nn, order and email ids demo-*, links on example.com.
import { eq, like, sql } from "drizzle-orm";
import { createDb } from "../src/lib/db/client";
import * as s from "../src/lib/db/schema";
import { SystemClock } from "../src/lib/market/clock";
import { isTradingDay, nextTradingDay, nyLocalToUtc } from "../src/lib/market/calendar";
import { FIXTURE_CALENDAR } from "../src/lib/market/fixtures";
import { runDbScript } from "./_db-script";

type Db = ReturnType<typeof createDb>;
const has = (f: string) => process.argv.includes(f);

function rng(seed: number) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

async function wipe(db: Db) {
  // children first; the rule_versions <-> emails loop is broken by removing the demo rule row before the demo emails
  for (const t of [s.source_trust_history, s.orders, s.trades, s.llm_calls, s.job_runs, s.risk_events, s.cycles, s.events, s.news_items,
    s.pending_confirmations, s.brake_events, s.portfolio_snapshots, s.api_usage]) await db.delete(t);
  // rule_versions is append-only (database trigger), so the one DEMO rule row and the email behind it stay; they are labelled DEMO.
  await db.delete(s.emails).where(sql`${s.emails.message_id} like 'demo-%' and ${s.emails.message_id} <> 'demo-in-1'`);
  await db.delete(s.ticker_profiles).where(like(s.ticker_profiles.name, "%(demo)"));
  await db.update(s.sources).set({ current_trust: sql`base_trust`, n_credited: 0, n_wins: 0 });
}

const DEMO = [
  // ticker, name, entry day index, exit day index (null = open), exit reason, pnl %, source domain, news url status, entry price
  ["ACME", "Acme Corp (demo)", 0, 1, "time_limit", 2.1, "reuters.com", 200, 48.2],
  ["BOLT", "Bolt Energy (demo)", 0, 0, "stop_loss", -3.0, "benzinga.com", 200, 22.5],
  ["CYGN", "Cygnus Bio (demo)", 1, 2, "take_profit", 4.2, "businesswire.com", 200, 61.0],
  ["DELT", "Delta Freight (demo)", 1, 3, "adverse_news", -1.8, "cnbc.com", 404, 35.4],
  ["EMBR", "Ember Foods (demo)", 1, 2, "time_limit", 0.6, "reuters.com", 200, 18.9],
  ["FJRD", "Fjord Software (demo)", 2, 3, "time_limit", 1.3, "prnewswire.com", null, 92.3],
  ["GRNT", "Granite Retail (demo)", 2, null, null, 0.9, "cnbc.com", 200, 40.0],
  ["HALO", "Halo Devices (demo)", 3, null, null, -0.4, "reuters.com", 200, 75.5],
  ["IRIS", "Iris Pharma (demo)", 3, null, null, 1.7, "benzinga.com", 200, 28.1],
] as const;
const SKIPPED = [["JUNO", "Juno Mining"], ["KITE", "Kite Media"], ["LUMA", "Luma Labs"], ["MIRA", "Mira Travel"]] as const;

async function add(db: Db) {
  const now = new SystemClock().now();
  const today = now.toISOString().slice(0, 10);
  // the 4 most recent trading days before today
  const days: string[] = [];
  for (let d = new Date(`${today}T12:00:00Z`); days.length < 4; d = new Date(d.getTime() - 86_400_000)) {
    const k = d.toISOString().slice(0, 10);
    if (k < today && isTradingDay(FIXTURE_CALENDAR, k)) days.unshift(k);
  }
  const at = (i: number, hhmm: string) => nyLocalToUtc(days[i], hhmm);
  const r = rng(7);
  const stale = has("--stale");

  const srcRows = await db.select().from(s.sources);
  const src = (domain: string) => srcRows.find((x) => x.domain === domain)!;

  await db.insert(s.ticker_profiles).values([...DEMO.map((d) => ({ ticker: d[0], name: d[1], sector: "Demo" })), ...SKIPPED.map((k) => ({ ticker: k[0], name: `${k[1]} (demo)`, sector: "Demo" }))])
    .onConflictDoNothing();

  // ----- emails and rules -----
  const [inMail] = await db.insert(s.emails).values({ direction: "inbound", message_id: "demo-in-1", from_domain: "example.org", received_at: at(1, "08:00"), category: "rule_change", verification: "verified", action_taken: "Asked for confirmation" }).onConflictDoNothing().returning();
  await db.insert(s.emails).values([
    { direction: "inbound", message_id: "demo-in-2", from_domain: "newsletter.example", received_at: at(2, "07:00"), category: "other_sender", verification: "other_sender", action_taken: "Ignored" },
    ...days.map((d, i) => ({ direction: "outbound", message_id: `demo-out-${i}`, from_domain: "system.example", received_at: at(i, "13:30"), sent_at: at(i, "13:30"), category: "daily_report", action_taken: "Report sent" })),
  ]);
  if (inMail) await db.insert(s.rule_versions).values({ effective_from: at(1, "09:00"), created_by: "email", source_email_id: inMail.id, params: { max_position_pct: 8, hold_days: 3 }, custom_instructions: ["Avoid trading biotech companies"], note: "DEMO: change requested by email" });
  await db.insert(s.pending_confirmations).values({ ref_code: "DEMO-CONF-1", kind: "rule_change", tier: 2, patch: { max_position_pct: 7 }, risk_numbers: { worst_case_pct: 0.7 }, rounds: 1, reminder_count: 1, last_reminded_at: new Date(now.getTime() - 3_600_000), closes_at: new Date(now.getTime() + 20 * 3_600_000) });

  // ----- cycles, events, risk events, jobs, costs -----
  const quiet = has("--quiet");
  const cycleDates = [...days, ...(quiet ? [nextTradingDay(FIXTURE_CALENDAR, today)] : [])];
  const cycleRows = await db.insert(s.cycles).values(cycleDates.map((d, i) => (i < 4
    ? { trading_date: d, status: "completed", candidates_count: 6 + i, entries_proposed: 3, entries_approved: DEMO.filter((x) => x[2] === i).length || 1, quiet_reason: null }
    : { trading_date: d, status: "completed", candidates_count: 4, entries_proposed: 0, entries_approved: 0, quiet_reason: "No news event passed every check" }))).returning();

  const llmIds: number[] = [];
  const sourceOf = new Map<string, number>();
  const tradeEvent = new Map<string, number>();
  for (const [i, d] of DEMO.entries()) {
    const so = src(d[6]);
    sourceOf.set(d[0], so.id);
    const [ni] = await db.insert(s.news_items).values({ source_id: so.id, external_id: `demo-${i}`, url: `https://example.com/demo/${d[0].toLowerCase()}`, title: `${d[1].replace(" (demo)", "")} announces a result (demo)`, publisher: so.name, published_at: at(d[2], "07:30"), tickers: [d[0]], url_status: d[7], excerpt: "demo" }).returning();
    const [ev] = await db.insert(s.events).values({ news_item_id: ni.id, ticker: d[0], event_type: "earnings_results", direction: "bullish", materiality: 4, surprise: 3, confirmed: true, novelty: "new", priced_in: "low", horizon: "3", summary: `${d[1].replace(" (demo)", "")} reported results above what analysts expected (demo).`, prompt_version: "demo-1", model: "gemini-demo", created_at: at(d[2], "07:45") }).returning();
    tradeEvent.set(d[0], ev.id);
    const [call] = await db.insert(s.llm_calls).values({ stage: "decide", prompt_version: "decide-v1", model: "gemini-demo", tokens_in: 4200, tokens_out: 650, cost_usd: 0.0123, status: "ok", at: at(d[2], "07:50") }).returning();
    llmIds.push(call.id);
  }
  for (const [j, k] of SKIPPED.entries()) {
    const di = j % 3;
    const [ni] = await db.insert(s.news_items).values({ source_id: src("reuters.com").id, external_id: `demo-skip-${j}`, url: `https://example.com/demo/${k[0].toLowerCase()}`, title: `${k[1]} in the news (demo)`, publisher: "Reuters", published_at: at(di, "07:00"), tickers: [k[0]], url_status: 200 }).returning();
    await db.insert(s.events).values({ news_item_id: ni.id, ticker: k[0], event_type: "analyst_action", direction: "bullish", materiality: 2, surprise: 2, confirmed: false, novelty: "repeat", priced_in: "high", summary: `${k[1]} was upgraded by one analyst (demo).`, prompt_version: "demo-1", model: "gemini-demo", created_at: at(di, "07:46") });
    await db.insert(s.risk_events).values({ cycle_id: cycleRows[di].id, ticker: k[0], rule_id: ["priced_in", "source_trust_min", "cash_floor", "price_moved"][j], detail: ["Already priced in", "Source trust below the minimum", "Would leave too little cash", "Price already moved before entry"][j], severity: "medium", at: at(di, "07:48") });
  }
  await db.insert(s.risk_events).values({ cycle_id: cycleRows[1].id, ticker: "ZETA", rule_id: "max_position_pct", detail: "Proposed size was 11% of the portfolio; the limit is 10%", severity: "high", at: at(1, "08:20") });

  await db.insert(s.job_runs).values(days.flatMap((d, i) => [
    { job_name: "decide", trading_date: d, status: "succeeded", started_at: at(i, "08:00"), finished_at: at(i, "08:03") },
    { job_name: "monitor", trading_date: d, status: i === 2 ? "failed" : "succeeded", started_at: at(i, "11:00"), finished_at: at(i, "11:01"), error: "demo private error text" },
    { job_name: "report", trading_date: d, status: "succeeded", started_at: at(i, "08:30"), finished_at: at(i, "08:31") },
  ]));
  await db.insert(s.api_usage).values(days.flatMap((d) => [{ provider: "tavily", date: d, calls: 12, est_cost_usd: 0.096 }, { provider: "exa", date: d, calls: 5, est_cost_usd: 0.035 }]));
  await db.insert(s.llm_calls).values(days.flatMap((d, i) => Array.from({ length: 5 }, () => ({ stage: "extract", prompt_version: "extract-v1", model: "gemini-demo", tokens_in: 2500, tokens_out: 400, cost_usd: 0.004, status: "ok", at: at(i, "07:30") }))));

  // ----- trades and orders -----
  const trades: { code: string; id: number; d: (typeof DEMO)[number]; qty: number; exitIdx: number | null }[] = [];
  for (const [i, d] of DEMO.entries()) {
    const code = `DEMO-${String(i + 1).padStart(2, "0")}`;
    const qty = Math.round((5000 + i * 450) / d[8]);
    const entryAt = at(d[2], "09:40");
    const exitAt = d[3] === null ? null : at(d[3], d[3] === d[2] ? "14:10" : "15:50");
    const exitPrice = d[3] === null ? null : +(d[8] * (1 + d[5] / 100)).toFixed(2);
    const deadlineIdx = Math.min(d[2] + 2, 3);
    const [t] = await db.insert(s.trades).values({
      trade_code: code, ticker: d[0], status: d[3] === null ? "open" : "closed", conviction_tier: ["A", "B", "B", "C"][i % 4], primary_event_id: tradeEvent.get(d[0]),
      entry_reason: `Results beat expectations and the market had not yet reacted (demo reason for ${d[0]}).`, entry_client_order_id: `demo-${code}-e`, entry_qty: qty, entry_price: d[8], entry_at: entryAt,
      stop_price: +(d[8] * 0.95).toFixed(2), exit_deadline_date: days[deadlineIdx], exit_reason_code: d[4], exit_reason_text: d[4] ? `Sold because of: ${d[4].replace("_", " ")} (demo).` : null,
      exit_price: exitPrice, exit_at: exitAt, exit_qty: d[3] === null ? null : qty, pnl_usd: d[3] === null ? null : +(qty * d[8] * d[5] / 100).toFixed(2), pnl_pct: d[3] === null ? null : d[5],
      trust_used: 0.75, risk_snapshot: { max_position_pct: { passed: true }, cash_floor: { passed: true }, source_trust_min: { passed: true }, one_open_per_ticker: true },
      decision_call_id: llmIds[i], market_move_pct: d[3] === null ? null : +(d[5] / 3).toFixed(2), cycle_id: cycleRows[d[2]].id, created_at: entryAt, updated_at: entryAt,
    }).returning();
    trades.push({ code, id: t.id, d, qty, exitIdx: d[3] });
    await db.insert(s.orders).values([
      { alpaca_order_id: `demo-${code}-a1`, client_order_id: `demo-${code}-e`, trade_id: t.id, side: "buy", qty, type: "market", status: "filled", filled_qty: qty, filled_avg_price: d[8], filled_at: entryAt, purpose: "entry", time_in_force: "day" },
      { alpaca_order_id: `demo-${code}-a2`, client_order_id: `demo-${code}-s`, trade_id: t.id, side: "sell", qty, type: "stop", status: d[4] === "stop_loss" ? "filled" : d[3] === null ? "new" : "canceled", filled_qty: d[4] === "stop_loss" ? qty : 0, filled_avg_price: d[4] === "stop_loss" ? exitPrice : null, stop_price: +(d[8] * 0.95).toFixed(2), purpose: "stop", time_in_force: "gtc" },
      ...(d[3] !== null && d[4] !== "stop_loss" ? [{ alpaca_order_id: `demo-${code}-a3`, client_order_id: `demo-${code}-x`, trade_id: t.id, side: "sell", qty, type: "market", status: "filled", filled_qty: qty, filled_avg_price: exitPrice, filled_at: exitAt, purpose: "exit", time_in_force: "day" }] : []),
    ]);
    if (d[3] !== null) {
      const so = src(d[6]);
      const old = 0.75, next = +(old + (d[5] > 0 ? 0.02 : -0.03)).toFixed(2);
      await db.insert(s.source_trust_history).values({ source_id: so.id, old, new: next, trade_id: t.id, reason: d[5] > 0 ? "Trade made money after the market's move" : "Trade lost money", at: exitAt!, exit_reason_code: d[4] });
      await db.update(s.sources).set({ current_trust: next, n_credited: sql`n_credited + 1`, n_wins: sql`n_wins + ${d[5] > 0 ? 1 : 0}` }).where(eq(s.sources.id, so.id));
    }
  }

  // ----- snapshots: every 30 minutes during each session, then one for "now" -----
  const spy0 = 602.4;
  let drift = 0, spyDrift = 0;
  const rows: (typeof s.portfolio_snapshots.$inferInsert)[] = [];
  const snap = (t: Date) => {
    drift += (r() - 0.46) * 0.0016; spyDrift += (r() - 0.48) * 0.0010;
    const equity = +(100_000 * (1 + drift)).toFixed(2);
    const held = trades.filter((x) => at(x.d[2], "09:40") <= t && (x.exitIdx === null || at(x.exitIdx, x.exitIdx === x.d[2] ? "14:10" : "15:50") > t));
    const positions = held.map((x) => ({ symbol: x.d[0], qty: x.qty, avgEntryPrice: x.d[8], marketValue: +(x.qty * x.d[8] * (1 + (x.d[5] / 100) * (r() + 0.3))).toFixed(2), currentPrice: x.d[8] }));
    const pv = positions.reduce((a, p) => a + p.marketValue, 0);
    rows.push({ taken_at: t, equity, cash: +(equity - pv).toFixed(2), positions_value: +pv.toFixed(2), positions, spy_price: +(spy0 * (1 + spyDrift)).toFixed(2) });
  };
  for (let i = 0; i < 4; i++) for (let m = 570; m <= 960; m += 30) snap(nyLocalToUtc(days[i], `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`));
  snap(new Date(now.getTime() - (stale ? 30 * 3_600_000 : 2 * 60_000)));
  await db.insert(s.portfolio_snapshots).values(rows);

  // ----- brakes -----
  await db.insert(s.brake_events).values({ brake: "order_breaker", detail: { reason: "demo: 3 order errors" }, at: at(0, "10:00"), reset_by: "karthik", reset_at: at(0, "12:00") });
  if (has("--halt")) await db.insert(s.brake_events).values({ brake: "halt", detail: { reason: "demo halt" }, at: new Date(now.getTime() - 40 * 60_000) });
}

void runDbScript("seed-demo", async (url) => {
  if (process.env.APP_ENV !== "local") throw new Error("Demo data is only written when APP_ENV=local.");
  const db = createDb(url);
  try {
    await wipe(db);
    if (has("--remove")) return;
    await add(db);

  } finally {
    await db.close();
  }
});
