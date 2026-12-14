import { describe, expect, it } from "vitest";
import { assertPaperBroker, loadEnv, requireBrakes } from "@/lib/config/env";
import { ConfigError } from "@/lib/safety/errors";

describe("config fixes (Step 2 review)", () => {
  it.each([
    "https://paper-api.alpaca.markets/v2",
    "https://paper-api.alpaca.markets/?x=1",
    "https://paper-api.alpaca.markets/#a",
    "https://api.alpaca.markets",
    "http://paper-api.alpaca.markets",
    undefined,
  ])("paper guard refuses %s with a ConfigError", (url) => {
    expect(() => assertPaperBroker(url)).toThrow(ConfigError);
  });
  it("paper guard accepts the trailing-slash form", () => {
    expect(() => assertPaperBroker("https://paper-api.alpaca.markets/")).not.toThrow();
  });
  it("rejects an impossible pilot date", () => {
    expect(() => loadEnv({ PILOT_END_DATE: "2026-13-45" })).toThrow(ConfigError);
    expect(loadEnv({ PILOT_END_DATE: "2026-12-18" }).PILOT_END_DATE).toBe("2026-12-18");
  });
  it("rejects a malformed email without echoing it", () => {
    const bad = "not-an-address-secretish";
    try {
      loadEnv({ KARTHIK_SENDER_EMAIL: bad });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      expect((e as Error).message).toContain("KARTHIK_SENDER_EMAIL");
      expect((e as Error).message).not.toContain(bad);
    }
    expect(loadEnv({ KARTHIK_SENDER_EMAIL: "karthik@example.test" }).KARTHIK_SENDER_EMAIL).toBeDefined();
  });
  it("rejects a CRON_SECRET under 40 characters", () => {
    expect(() => loadEnv({ CRON_SECRET: "short" })).toThrow(ConfigError);
    expect(() => loadEnv({ CRON_SECRET: "x".repeat(40) })).not.toThrow();
  });
  it("blank switches fall back to the safe defaults", () => {
    const env = loadEnv({ TRADING_ENABLED: "", DRY_RUN: " " });
    expect(env.TRADING_ENABLED).toBe(false);
    expect(env.DRY_RUN).toBe(true);
  });
  it("a missing or invalid brake refuses with a ConfigError", () => {
    const ok = { AI_DAILY_BUDGET_USD: "1", AI_TOTAL_BUDGET_USD: "5", MAX_LLM_CALLS_PER_RUN: "50", MAX_ORDERS_PER_DAY: "100" };
    expect(requireBrakes(ok).maxOrdersPerDay).toBe(100);
    expect(() => requireBrakes({ ...ok, MAX_ORDERS_PER_DAY: "" })).toThrow(ConfigError);
    expect(() => requireBrakes({ ...ok, MAX_ORDERS_PER_DAY: "abc" })).toThrow(ConfigError);
    expect(() => requireBrakes({ ...ok, MAX_LLM_CALLS_PER_RUN: "2.5" })).toThrow(ConfigError);
  });
});
