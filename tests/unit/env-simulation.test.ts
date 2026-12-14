// Written by backend, to be reviewed. SIMULATION_MODE=true does not need the real Alpaca, Gemini or email keys.
import { describe, expect, it } from "vitest";
import { REQUIRED_FOR_TRADING, requireTradingEnv, SIMULATION_OPTIONAL } from "@/lib/config/env";
import { ConfigError } from "@/lib/safety/errors";

const full: Record<string, string> = Object.fromEntries(REQUIRED_FOR_TRADING.map((n) => [n, "x-value-123456"]));
Object.assign(full, {
  ALPACA_BASE_URL: "https://paper-api.alpaca.markets", ALPACA_DATA_URL: "https://data.alpaca.markets",
  SYSTEM_EMAIL_ADDRESS: "sys@example.com", REPORT_TO_EMAIL: "r@example.com", KARTHIK_SENDER_EMAIL: "k@example.com", ADMIN_ALERT_EMAIL: "a@example.com",
  SMTP_PORT: "587", IMAP_PORT: "993", MAIL_IGNORE_BEFORE: "2026-12-12T00:00:00Z", APP_BASE_URL: "http://localhost:3000",
  CRON_SECRET: "c".repeat(40), PILOT_START_DATE: "2026-12-14", PILOT_END_DATE: "2026-12-18", APP_ENV: "local",
  TRADING_ENABLED: "false", DRY_RUN: "true", CLOSE_ALL_AT_PILOT_END: "true", SIMULATION_MODE: "false",
  AI_DAILY_BUDGET_USD: "1", AI_TOTAL_BUDGET_USD: "5", MAX_LLM_CALLS_PER_RUN: "50", MAX_ORDERS_PER_DAY: "100",
});
const without = (names: readonly string[], extra: Record<string, string> = {}) => {
  const e = { ...full, ...extra };
  for (const n of names) delete e[n];
  return e;
};

describe("simulation mode and keys", () => {
  it("real mode still requires the real keys", () => {
    expect(() => requireTradingEnv(full)).not.toThrow();
    for (const n of SIMULATION_OPTIONAL) expect(() => requireTradingEnv(without([n]))).toThrow(new RegExp(n));
  });
  it("simulation mode runs without them", () => {
    expect(() => requireTradingEnv(without(SIMULATION_OPTIONAL, { SIMULATION_MODE: "true" }))).not.toThrow();
  });
  it("simulation mode still requires everything else and the paper URL (K1)", () => {
    expect(() => requireTradingEnv(without([...SIMULATION_OPTIONAL, "CRON_SECRET"], { SIMULATION_MODE: "true" }))).toThrow(/CRON_SECRET/);
    expect(() => requireTradingEnv(without(SIMULATION_OPTIONAL, { SIMULATION_MODE: "true", ALPACA_BASE_URL: "https://api.alpaca.markets" }))).toThrow(ConfigError);
  });
  it("only the four key variables are relaxed", () => {
    expect([...SIMULATION_OPTIONAL].sort()).toEqual(["ALPACA_KEY_ID", "ALPACA_SECRET_KEY", "GEMINI_API_KEY", "SYSTEM_EMAIL_APP_PASSWORD"]);
  });
});
