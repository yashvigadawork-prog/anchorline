import { describe, expect, it } from "vitest";
import { loadEnv, MAX_BUDGET_USD, MAX_COUNT, readBrakes, requireBrakes } from "@/lib/config/env";

const OK = { AI_DAILY_BUDGET_USD: "1", AI_TOTAL_BUDGET_USD: "5", MAX_LLM_CALLS_PER_RUN: "50", MAX_ORDERS_PER_DAY: "100" };

describe("readBrakes (ARCHITECTURE 13.1, decision B)", () => {
  it("returns the parsed brakes when all four are valid", () => {
    expect(readBrakes(OK)).toEqual({ ok: true, brakes: { aiDailyBudgetUsd: 1, aiTotalBudgetUsd: 5, maxLlmCallsPerRun: 50, maxOrdersPerDay: 100 } });
  });
  it("never throws on blank, missing or invalid values; lists the names only", () => {
    const src = { AI_DAILY_BUDGET_USD: "", MAX_LLM_CALLS_PER_RUN: "0x10", MAX_ORDERS_PER_DAY: "SECRET-CANARY" };
    const r = readBrakes(src);
    expect(r).toEqual({ ok: false, missing: ["AI_DAILY_BUDGET_USD", "AI_TOTAL_BUDGET_USD", "MAX_LLM_CALLS_PER_RUN", "MAX_ORDERS_PER_DAY"] });
    expect(JSON.stringify(r)).not.toContain("SECRET-CANARY");
    expect(() => readBrakes({})).not.toThrow();
  });
  it("QA-O1: refuses absurd values above the upper bounds; accepts the bounds themselves", () => {
    for (const [name, bad] of [
      ["AI_DAILY_BUDGET_USD", "99999999999999999999"],
      ["AI_TOTAL_BUDGET_USD", "10000.01"],
      ["MAX_LLM_CALLS_PER_RUN", "100001"],
      ["MAX_ORDERS_PER_DAY", "99999999999999999999"],
    ] as const) {
      expect(readBrakes({ ...OK, [name]: bad })).toEqual({ ok: false, missing: [name] });
      expect(() => requireBrakes({ ...OK, [name]: bad })).toThrow();
    }
    const edge = readBrakes({ ...OK, AI_TOTAL_BUDGET_USD: String(MAX_BUDGET_USD), MAX_ORDERS_PER_DAY: String(MAX_COUNT) });
    expect(edge.ok).toBe(true);
  });
});

describe("SMTP_PORT / IMAP_PORT: digits only, 1 to 65535", () => {
  it("accepts plain ports, rejects hex, exponent, decimals, signs and out-of-range", () => {
    expect(loadEnv({ SMTP_PORT: " 587 ", IMAP_PORT: "993" })).toMatchObject({ SMTP_PORT: 587, IMAP_PORT: 993 });
    for (const bad of ["0x24B", "5.87e2", "587.0", "+587", "-1", "0", "65536", "abc"]) {
      expect(() => loadEnv({ SMTP_PORT: bad })).toThrow();
      expect(() => loadEnv({ IMAP_PORT: bad })).toThrow();
    }
  });
});
