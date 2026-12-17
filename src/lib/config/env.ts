import { z } from "zod";
import { ConfigError } from "@/lib/safety/errors";

// Spec Part 5.4 / 7.5. This module never puts a variable VALUE into an error, a return
// message or a log line. Errors name variables only.

type Source = Record<string, string | undefined>;

// ---------- variable groups (check-env and requireTradingEnv share these) ----------

export const REQUIRED_FOR_TRADING = [
  "ALPACA_KEY_ID",
  "ALPACA_SECRET_KEY",
  "ALPACA_BASE_URL",
  "ALPACA_DATA_URL",
  "GEMINI_API_KEY",
  "GEMINI_MODEL_FAST",
  "GEMINI_MODEL_SMART",
  "DATABASE_URL",
  "DATABASE_URL_READONLY",
  "SYSTEM_EMAIL_ADDRESS",
  "SYSTEM_EMAIL_APP_PASSWORD",
  "SMTP_HOST",
  "SMTP_PORT",
  "IMAP_HOST",
  "IMAP_PORT",
  "MAIL_IGNORE_BEFORE",
  "REPORT_TO_EMAIL",
  "KARTHIK_SENDER_EMAIL",
  "ADMIN_ALERT_EMAIL", // alerts cannot reach the admin without it
  "TAVILY_API_KEY",
  "FIRECRAWL_API_KEY",
  "SEC_USER_AGENT",
  "APP_ENV",
  "APP_BASE_URL",
  "CRON_SECRET",
  "PILOT_START_DATE",
  "PILOT_END_DATE",
  "TRADING_ENABLED",
  "DRY_RUN",
  "CLOSE_ALL_AT_PILOT_END",
  "SIMULATION_MODE",
] as const;

/** Real-service keys that simulation mode (SIMULATION_MODE=true) does not need. */
export const SIMULATION_OPTIONAL: readonly string[] = ["ALPACA_KEY_ID", "ALPACA_SECRET_KEY", "GEMINI_API_KEY", "SYSTEM_EMAIL_APP_PASSWORD"];

export const BRAKE_VARS = [
  "AI_DAILY_BUDGET_USD",
  "AI_TOTAL_BUDGET_USD",
  "MAX_LLM_CALLS_PER_RUN",
  "MAX_ORDERS_PER_DAY",
] as const;

// Blank means tracing/news fallback is off; the system still runs.
export const OPTIONAL_VARS = [
  "EXA_API_KEY",
  "LANGFUSE_PUBLIC_KEY",
  "LANGFUSE_SECRET_KEY",
  "LANGFUSE_HOST",
] as const;

// Values that must never reach a log, prompt or trace.
const SECRET_VARS = [
  "ALPACA_KEY_ID",
  "ALPACA_SECRET_KEY",
  "GEMINI_API_KEY",
  "DATABASE_URL",
  "DATABASE_URL_READONLY",
  "SYSTEM_EMAIL_APP_PASSWORD",
  "TAVILY_API_KEY",
  "FIRECRAWL_API_KEY",
  "EXA_API_KEY",
  "LANGFUSE_PUBLIC_KEY",
  "LANGFUSE_SECRET_KEY",
  "CRON_SECRET",
] as const;

export const isSet = (source: Source, name: string): boolean =>
  (source[name] ?? "").trim() !== "";

// ---------- paper-only guard (K1 / H1) ----------

const PAPER_HOST = "paper-api.alpaca.markets";

/** Throws unless the URL is exactly https://paper-api.alpaca.markets. The URL is never echoed. */
export function assertPaperBroker(url: string | undefined): void {
  let u: URL | null = null;
  try {
    u = url ? new URL(url) : null;
  } catch {
    u = null;
  }
  const ok =
    u !== null &&
    u.protocol === "https:" &&
    u.hostname === PAPER_HOST &&
    u.port === "" &&
    u.username === "" &&
    u.password === "" &&
    (u.pathname === "/" || u.pathname === "") &&
    u.search === "" &&
    u.hash === "";
  if (!ok) {
    throw new ConfigError(
      "config",
      `ALPACA_BASE_URL must be https://${PAPER_HOST} (paper trading only). Refusing to start.`,
    );
  }
}

// ---------- typed env ----------

const blankToUndef = (v: unknown) =>
  typeof v === "string" && v.trim() === "" ? undefined : v;

const optText = z.preprocess(blankToUndef, z.string().trim().optional());
const optUrl = z.preprocess(blankToUndef, z.url().optional());
// Digits only (Number() would also take 0x1BB, 1e3, 587.0); 1 to 65535.
const optPort = z.preprocess(blankToUndef, z.string().trim().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(65535)).optional());
const optDate = z.preprocess(blankToUndef, z.iso.date().optional()); // a real date, not just the YYYY-MM-DD shape
const optEmail = z.preprocess(blankToUndef, z.email().optional());
const optTimestamp = z.preprocess(blankToUndef, z.iso.datetime({ offset: true }).optional());
// Switches: missing means the safe default. Anything other than true/false is an error.
const bool = (def: "true" | "false") =>
  z.preprocess(blankToUndef, z.enum(["true", "false"]).default(def).transform((v) => v === "true"));

const envSchema = z.object({
  ALPACA_KEY_ID: optText,
  ALPACA_SECRET_KEY: optText,
  ALPACA_BASE_URL: optUrl,
  ALPACA_DATA_URL: optUrl,
  GEMINI_API_KEY: optText,
  GEMINI_MODEL_FAST: optText,
  GEMINI_MODEL_SMART: optText,
  DATABASE_URL: optText,
  DATABASE_URL_READONLY: optText,
  SYSTEM_EMAIL_ADDRESS: optEmail,
  SYSTEM_EMAIL_APP_PASSWORD: optText,
  SMTP_HOST: optText,
  SMTP_PORT: optPort,
  IMAP_HOST: optText,
  IMAP_PORT: optPort,
  MAIL_IGNORE_BEFORE: optTimestamp,
  REPORT_TO_EMAIL: optEmail,
  REPORT_TO_EMAIL_TEST: optEmail, // optional; see recipients() in email/gmail.ts
  KARTHIK_SENDER_EMAIL: optEmail,
  ADMIN_ALERT_EMAIL: optEmail,
  TAVILY_API_KEY: optText,
  FIRECRAWL_API_KEY: optText,
  EXA_API_KEY: optText,
  SEC_USER_AGENT: optText,
  LANGFUSE_PUBLIC_KEY: optText,
  LANGFUSE_SECRET_KEY: optText,
  LANGFUSE_HOST: optText,
  APP_ENV: z.preprocess(blankToUndef, z.enum(["local", "test", "production"]).default("local")),
  APP_BASE_URL: optUrl,
  CRON_SECRET: z.preprocess(blankToUndef, z.string().trim().min(40).optional()), // Part 5.4: 40+ characters
  PILOT_START_DATE: optDate,
  PILOT_END_DATE: optDate,
  TRADING_ENABLED: bool("false"),
  DRY_RUN: bool("true"),
  CLOSE_ALL_AT_PILOT_END: bool("true"),
  SIMULATION_MODE: bool("false"),
  // Extra in-session planning rounds after the evening plan. 0 = off (default). Max 4.
  INTRADAY_ROUNDS: z.preprocess(blankToUndef, z.string().regex(/^[0-4]$/).transform(Number).default(0)),
});

export type Env = z.infer<typeof envSchema>;

/** Names and rule messages only. Zod issue messages do not contain the input value. */
function describeIssues(err: z.ZodError): string {
  return err.issues.map((i) => `${i.path.join(".") || "(env)"}: ${i.message}`).join("; ");
}

/** Parses the environment. Throws on a malformed value (names only). Blank is allowed here. */
export function loadEnv(source: Source = process.env): Env {
  const r = envSchema.safeParse(source);
  if (!r.success) throw new ConfigError("config", `Invalid environment: ${describeIssues(r.error)}`);
  return r.data;
}

// ---------- brakes (Part 7.5): blank or invalid means MISSING, AI calls and orders must refuse ----------

export type Brakes = {
  aiDailyBudgetUsd: number;
  aiTotalBudgetUsd: number;
  maxLlmCallsPerRun: number;
  maxOrdersPerDay: number;
};

// Plain decimal only, checked before Number(): Number() also accepts 0x10, 0b11, 0o7 and 1e3.
// Upper bounds (ARCHITECTURE 13.1, QA-O1) only refuse absurd values such as 99999999999999999999; they never loosen a brake.
export const MAX_BUDGET_USD = 10_000;
export const MAX_COUNT = 100_000;
const money = z.string().regex(/^\d+(\.\d+)?$/).transform(Number).pipe(z.number().positive().max(MAX_BUDGET_USD));
const count = z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().positive().max(MAX_COUNT));

export type BrakeState = { ok: true; brakes: Brakes } | { ok: false; missing: (typeof BRAKE_VARS)[number][] };

/** Never throws. Blank or invalid brakes are listed in `missing` (names only) so jobs can stop buys and AI calls but still sell. */
export function readBrakes(source: Source = process.env): BrakeState {
  const parse = (name: (typeof BRAKE_VARS)[number], schema: z.ZodType<number, string>) => {
    const raw = source[name];
    if (typeof raw !== "string" || raw.trim() === "") return undefined;
    const r = schema.safeParse(raw.trim());
    return r.success ? r.data : undefined;
  };
  const v = {
    AI_DAILY_BUDGET_USD: parse("AI_DAILY_BUDGET_USD", money),
    AI_TOTAL_BUDGET_USD: parse("AI_TOTAL_BUDGET_USD", money),
    MAX_LLM_CALLS_PER_RUN: parse("MAX_LLM_CALLS_PER_RUN", count),
    MAX_ORDERS_PER_DAY: parse("MAX_ORDERS_PER_DAY", count),
  };
  const missing = BRAKE_VARS.filter((n) => v[n] === undefined);
  if (missing.length > 0) return { ok: false, missing };
  return {
    ok: true,
    brakes: {
      aiDailyBudgetUsd: v.AI_DAILY_BUDGET_USD!,
      aiTotalBudgetUsd: v.AI_TOTAL_BUDGET_USD!,
      maxLlmCallsPerRun: v.MAX_LLM_CALLS_PER_RUN!,
      maxOrdersPerDay: v.MAX_ORDERS_PER_DAY!,
    },
  };
}

/** Call before any AI call or order placing. Throws naming every missing or invalid brake. */
export function requireBrakes(source: Source = process.env): Brakes {
  const state = readBrakes(source);
  if (!state.ok) {
    throw new ConfigError("config", `Brake values missing or invalid: ${state.missing.join(", ")}. AI calls and order placing refuse to run.`);
  }
  return state.brakes;
}

/** Full start-up guard for trading code: env parses, nothing required is blank, paper broker, brakes set. */
export function requireTradingEnv(source: Source = process.env): { env: Env; brakes: Brakes } {
  const env = loadEnv(source);
  // Simulation uses SimBroker, a fake LLM and a fake mailer, so the real keys are not needed (spec 7.3).
  // The paper-URL guard below still runs: no switch relaxes K1.
  const required = env.SIMULATION_MODE ? REQUIRED_FOR_TRADING.filter((n) => !SIMULATION_OPTIONAL.includes(n)) : REQUIRED_FOR_TRADING;
  const missing = required.filter((n) => !isSet(source, n));
  // Switches have safe defaults, so a blank one is not "missing".
  const trulyMissing = missing.filter(
    (n) => !["TRADING_ENABLED", "DRY_RUN", "CLOSE_ALL_AT_PILOT_END", "SIMULATION_MODE", "APP_ENV"].includes(n),
  );
  if (trulyMissing.length > 0) throw new ConfigError("config", `Required variables missing: ${trulyMissing.join(", ")}.`);
  assertPaperBroker(env.ALPACA_BASE_URL);
  return { env, brakes: requireBrakes(source) };
}

// ---------- redaction for logs, prompts and traces ----------

const MASK = "[redacted]";

/** Masks emails, connection-string logins, bearer tokens, key-like strings and any known secret value. */
export function redact(text: string, source: Source = process.env): string {
  let out = text;
  for (const name of SECRET_VARS) {
    const val = (source[name] ?? "").trim();
    if (val.length < 6) continue;
    for (const form of new Set([val, val.replace(/\s+/g, "")])) out = out.split(form).join(MASK);
  }
  return out
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s/@]+@/gi, (m) => m.replace(/\/\/.*@/, `//${MASK}@`)) // user:pass@host
    .replace(/Bearer\s+[^\s"']+/gi, `Bearer ${MASK}`)
    .replace(/[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g, "***@$1") // keeps the domain only
    .replace(/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}\b/g, MASK); // key-like
}
