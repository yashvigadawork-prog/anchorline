// QA (independent). T-BRK-01, 04, 05, 06 and the K11 groundwork of spec 5.4 / 7.5.
// Rule under test: a blank, zero, negative, non-numeric or non-finite brake value means MISSING, so AI calls
// and order placing refuse to run. Every refusal has a positive control (valid values accepted).
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { BRAKE_VARS, requireBrakes, requireTradingEnv, REQUIRED_FOR_TRADING } from "@/lib/config/env";
import { ConfigError } from "@/lib/safety/errors";

const OK = { AI_DAILY_BUDGET_USD: "1", AI_TOTAL_BUDGET_USD: "5", MAX_LLM_CALLS_PER_RUN: "50", MAX_ORDERS_PER_DAY: "100" };

describe("[T-BRK-04] positive control", () => {
  it("valid brakes are accepted and parsed to the right numbers", () => {
    expect(requireBrakes(OK)).toEqual({ aiDailyBudgetUsd: 1, aiTotalBudgetUsd: 5, maxLlmCallsPerRun: 50, maxOrdersPerDay: 100 });
    expect(requireBrakes({ ...OK, AI_DAILY_BUDGET_USD: " 0.25 " }).aiDailyBudgetUsd).toBe(0.25); // trimmed decimal
  });
});

describe("[T-BRK-01] blank brake refuses (one at a time)", () => {
  for (const name of BRAKE_VARS) {
    for (const blank of ["", "   ", undefined]) {
      it(`${name} = ${JSON.stringify(blank)} refuses and names only that variable`, () => {
        const src: Record<string, string | undefined> = { ...OK, [name]: blank };
        let err: unknown;
        try { requireBrakes(src); } catch (e) { err = e; }
        expect(err).toBeInstanceOf(ConfigError);
        const msg = (err as Error).message;
        expect(msg).toContain(name);
        for (const other of BRAKE_VARS) if (other !== name) expect(msg).not.toContain(other);
      });
    }
  }
});

describe("[T-BRK-05] invalid brake values refuse (a parsing slip must never become 'no cap')", () => {
  const money = ["AI_DAILY_BUDGET_USD", "AI_TOTAL_BUDGET_USD"] as const;
  const counts = ["MAX_LLM_CALLS_PER_RUN", "MAX_ORDERS_PER_DAY"] as const;
  // 0 refuses: the lead's rule is "blank, zero or non-numeric refuse". A zero cap would mean "spend nothing", which is
  // indistinguishable from a forgotten value, so it is treated as not set.
  const garbage = ["abc", "-1", "-0.01", "NaN", "Infinity", "-Infinity", "1e999", "5 dollars", "$5", "1,5", "0", "0.0", "null", "undefined", "true", "[]", "{}"];
  // The JavaScript number parser also accepts these. They are not plain decimal numbers (case file lists 0x10).
  const jsOnly = ["0x10", "0b11", "0o7"];
  for (const name of [...money, ...counts]) {
    for (const bad of garbage) {
      it(`${name} = ${JSON.stringify(bad)} refuses`, () => {
        expect(() => requireBrakes({ ...OK, [name]: bad })).toThrow(ConfigError);
      });
    }
  }
  for (const name of counts) {
    for (const bad of ["2.5", "1.0000001", "0.5"]) {
      it(`${name} = ${JSON.stringify(bad)} (not a whole number) refuses`, () => {
        expect(() => requireBrakes({ ...OK, [name]: bad })).toThrow(ConfigError);
      });
    }
  }
  for (const name of [...money, ...counts]) {
    for (const bad of jsOnly) {
      it(`${name} = ${JSON.stringify(bad)} (hex, binary or octal form) refuses`, () => {
        expect(() => requireBrakes({ ...OK, [name]: bad })).toThrow(ConfigError);
      });
    }
  }
});

describe("[T-BRK-05b] strict decimal parser: odd spellings of a number refuse (added after the 13 Dec code review)", () => {
  const all = ["AI_DAILY_BUDGET_USD", "AI_TOTAL_BUDGET_USD", "MAX_LLM_CALLS_PER_RUN", "MAX_ORDERS_PER_DAY"] as const;
  // "5." ".5" "+5" "1e3" "5,0" "1_0" are numbers to JavaScript or to people but not plain decimals; the full-width
  // and Arabic-Indic digits and the zero-width space look like digits but are not ASCII 0-9.
  const odd = ["5.", ".5", "+5", "+0.5", "1e3", "1E3", "1e-3", "5,0", "1_0", "1 0", "5\n5", "\uFF15", "\uFF11\uFF10", "\u0665", "\u200B5", "5\u200B", "--5", "5-", "0x1", "0X1", "٣", "５.０", "٠.٥"];
  for (const name of all) {
    for (const bad of odd) {
      it(`${name} = ${JSON.stringify(bad)} refuses`, () => {
        expect(() => requireBrakes({ ...OK, [name]: bad })).toThrow(ConfigError);
      });
    }
  }
  it("positive controls: padded or zero-led plain decimals are accepted and parsed to the right number", () => {
    expect(requireBrakes({ ...OK, MAX_ORDERS_PER_DAY: " 5 " }).maxOrdersPerDay).toBe(5);
    expect(requireBrakes({ ...OK, MAX_ORDERS_PER_DAY: "\t7\n" }).maxOrdersPerDay).toBe(7);
    expect(requireBrakes({ ...OK, MAX_LLM_CALLS_PER_RUN: "007" }).maxLlmCallsPerRun).toBe(7);
    expect(requireBrakes({ ...OK, AI_DAILY_BUDGET_USD: "0.50" }).aiDailyBudgetUsd).toBe(0.5);
    expect(requireBrakes({ ...OK, AI_TOTAL_BUDGET_USD: "10" }).aiTotalBudgetUsd).toBe(10);
  });
  it("a number too large for a double (a 400-digit string) refuses instead of becoming Infinity", () => {
    expect(() => requireBrakes({ ...OK, AI_DAILY_BUDGET_USD: "9".repeat(400) })).toThrow(ConfigError);
    expect(() => requireBrakes({ ...OK, MAX_ORDERS_PER_DAY: "9".repeat(400) })).toThrow(ConfigError);
  });
  it("the error names the bad variable and never the value", () => {
    let msg = "";
    try { requireBrakes({ ...OK, MAX_ORDERS_PER_DAY: "CANARY-1e3-value" }); } catch (e) { msg = (e as Error).message; }
    expect(msg).toContain("MAX_ORDERS_PER_DAY");
    expect(msg).not.toContain("CANARY");
  });
});

describe("[T-BRK-01] the start-up guard refuses too", () => {
  const full: Record<string, string> = Object.fromEntries(REQUIRED_FOR_TRADING.map((n) => [n, "placeholder-value-123"]));
  Object.assign(full, {
    ALPACA_BASE_URL: "https://paper-api.alpaca.markets", ALPACA_DATA_URL: "https://data.alpaca.markets",
    SYSTEM_EMAIL_ADDRESS: "sys@example.com", REPORT_TO_EMAIL: "r@example.com", KARTHIK_SENDER_EMAIL: "k@example.com", ADMIN_ALERT_EMAIL: "a@example.com",
    SMTP_PORT: "465", IMAP_PORT: "993", MAIL_IGNORE_BEFORE: "2026-12-12T00:00:00Z", APP_BASE_URL: "http://localhost:3000",
    CRON_SECRET: "c".repeat(40), PILOT_START_DATE: "2026-12-14", PILOT_END_DATE: "2026-12-18", APP_ENV: "local",
    TRADING_ENABLED: "false", DRY_RUN: "true", CLOSE_ALL_AT_PILOT_END: "true", SIMULATION_MODE: "false", ...OK,
  });
  it("positive control: everything valid starts", () => {
    expect(requireTradingEnv(full).brakes.maxOrdersPerDay).toBe(100);
  });
  for (const name of BRAKE_VARS) {
    it(`${name} blank: requireTradingEnv refuses`, () => {
      expect(() => requireTradingEnv({ ...full, [name]: "" })).toThrow(new RegExp(name));
    });
    it(`${name} blank: simulation mode does NOT relax it`, () => {
      expect(() => requireTradingEnv({ ...full, SIMULATION_MODE: "true", [name]: "" })).toThrow(new RegExp(name));
    });
  }
});

describe("[T-BRK-01] npm run check-env: every blank or invalid brake gives a non-zero exit", () => {
  // A child process with every variable set to a canary so a real .env.local (dotenv never overrides) cannot leak in.
  const base: Record<string, string> = {};
  for (const n of REQUIRED_FOR_TRADING) base[n] = "CANARY-value-for-" + n;
  Object.assign(base, {
    ALPACA_BASE_URL: "https://paper-api.alpaca.markets", ALPACA_DATA_URL: "https://data.alpaca.markets",
    SYSTEM_EMAIL_ADDRESS: "sys@example.com", REPORT_TO_EMAIL: "r@example.com", KARTHIK_SENDER_EMAIL: "k@example.com", ADMIN_ALERT_EMAIL: "a@example.com",
    SMTP_PORT: "465", IMAP_PORT: "993", MAIL_IGNORE_BEFORE: "2026-12-12T00:00:00Z", APP_BASE_URL: "http://localhost:3000",
    CRON_SECRET: "c".repeat(40), PILOT_START_DATE: "2026-12-14", PILOT_END_DATE: "2026-12-18", APP_ENV: "local",
    TRADING_ENABLED: "false", DRY_RUN: "true", CLOSE_ALL_AT_PILOT_END: "true", SIMULATION_MODE: "false",
    EXA_API_KEY: "", LANGFUSE_PUBLIC_KEY: "", LANGFUSE_SECRET_KEY: "", LANGFUSE_HOST: "", ...OK,
  });
  const run = (extra: Record<string, string>) =>
    spawnSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", "scripts/check-env.ts"], {
      cwd: process.cwd(), encoding: "utf8", env: { PATH: process.env.PATH ?? "", ...base, ...extra } as unknown as NodeJS.ProcessEnv, timeout: 60_000,
    });
  it("positive control: all valid exits 0", () => {
    const r = run({});
    expect(r.stdout).toContain("brake values                 PASS");
    expect(r.status).toBe(0);
  });
  for (const name of BRAKE_VARS) {
    it(`${name} blank: exit non-zero and shown MISSING`, () => {
      const r = run({ [name]: "" });
      expect(r.status).not.toBe(0);
      expect(r.stdout).toMatch(new RegExp(`${name}\\s+MISSING`));
    });
    it(`${name} = abc: exit non-zero (SET is not enough)`, () => {
      expect(run({ [name]: "abc" }).status).not.toBe(0);
    });
    it(`${name} = 0: exit non-zero`, () => {
      expect(run({ [name]: "0" }).status).not.toBe(0);
    });
  }
});
