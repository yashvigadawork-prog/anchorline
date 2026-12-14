// npm run check-live. READ-ONLY checks of the real services. Never places an order. Prints PASS or FAIL and a short
// reason code per service: no response bodies, no keys, no balances (spec Part 5.3).
import { config } from "dotenv";
import { sql } from "drizzle-orm";
import { AlpacaBroker } from "../src/lib/broker/alpaca";
import { AppError } from "../src/lib/broker/types";
import { redact } from "../src/lib/config/env";
import { createDb } from "../src/lib/db/client";
import { SystemClock } from "../src/lib/market/clock";

config({ path: ".env.local", quiet: true });

type Result = { ok: boolean; reason: string };
const show = (name: string, r: Result) => console.log(`${r.ok ? "PASS" : "FAIL"}  ${name.padEnd(22)} ${r.reason}`);
const code = (e: unknown) => redact(e instanceof AppError ? e.code : e instanceof Error ? e.name : "ERROR");
const env = (n: string) => (process.env[n] ?? "").trim();
const httpReason = (status: number) =>
  status === 401 || status === 403 ? `HTTP_${status}_key_rejected`
  : status === 404 ? "HTTP_404_not_found_check_name"
  : status === 429 ? "HTTP_429_plan_or_rate_limit"
  : `HTTP_${status}`;

async function neon(): Promise<Result> {
  const db = createDb();
  try {
    const r = await db.execute(sql`select 1 as one`);
    return { ok: (r.rows[0] as { one: number }).one === 1, reason: "select_1" };
  } finally {
    await db.close();
  }
}

async function alpaca(): Promise<Result> {
  const broker = new AlpacaBroker({ clock: new SystemClock() });
  const account = await broker.getAccount();
  const clock = await broker.getClock();
  const days = await broker.getCalendar("2026-12-14", "2026-12-18");
  const flags = {
    account_active: account.status === "ACTIVE", trading_blocked: account.tradingBlocked,
    account_blocked: account.accountBlocked, cash_positive: account.cash > 0,
  };
  // Dec is New York winter time: 09:30 and 16:00 local are 14:30 and 21:00 UTC.
  const calOk = days.length === 5 && days.every((d) => d.openUtc.toISOString().slice(11, 16) === "14:30" && d.closeUtc.toISOString().slice(11, 16) === "21:00");
  const ok = flags.account_active && !flags.trading_blocked && !flags.account_blocked && flags.cash_positive &&
    clock.nextOpen > clock.timestamp && calOk;
  return { ok, reason: `paper_url_guard_ok ${Object.entries(flags).map(([k, v]) => `${k}=${v}`).join(" ")} clock_ok=true calendar_14_to_18_dec_ok=${calOk}` };
}

async function gemini(model: string): Promise<Result> {
  if (model === "") return { ok: false, reason: "model_name_blank" };
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": env("GEMINI_API_KEY"), "content-type": "application/json" },
    body: JSON.stringify({ contents: [{ parts: [{ text: "Reply with the single word OK" }] }], generationConfig: { maxOutputTokens: 64 } }),
    signal: AbortSignal.timeout(30_000),
  });
  return { ok: res.ok, reason: res.ok ? "generateContent_200" : httpReason(res.status) };
}

// Cheapest authenticated endpoints: both are account/credit lookups, not searches or scrapes.
async function bearerGet(url: string, key: string): Promise<Result> {
  if (key === "") return { ok: false, reason: "key_blank" };
  const res = await fetch(url, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) });
  return { ok: res.ok, reason: res.ok ? "usage_200" : httpReason(res.status) };
}

async function run(name: string, fn: () => Promise<Result>) {
  try {
    show(name, await fn());
  } catch (e) {
    show(name, { ok: false, reason: `error_${code(e)}` });
  }
}

async function main() {
  await run("Neon", neon);
  await run("Alpaca (paper)", alpaca);
  await run("Gemini FAST", () => gemini(env("GEMINI_MODEL_FAST")));
  await run("Gemini SMART", () => gemini(env("GEMINI_MODEL_SMART")));
  await run("Tavily", () => bearerGet("https://api.tavily.com/usage", env("TAVILY_API_KEY")));
  await run("Firecrawl", () => bearerGet("https://api.firecrawl.dev/v2/team/credit-usage", env("FIRECRAWL_API_KEY")));
  console.log("SKIP  Langfuse");
}

void main();
