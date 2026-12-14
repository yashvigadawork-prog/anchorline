// QA (independent). T-K1-01 to T-K1-19: the broker address must be exactly https://paper-api.alpaca.markets.
// Every refusal case also checks that no network request was made, and a positive control proves the guard
// does not simply refuse everything.
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { AlpacaBroker } from "@/lib/broker/alpaca";
import { assertPaperBroker, REQUIRED_FOR_TRADING, requireTradingEnv } from "@/lib/config/env";
import { createFakeClock } from "@/lib/market/clock";
import { ConfigError } from "@/lib/safety/errors";
import { ACCOUNT, ENV, json, mockFetch } from "./_alpaca-mock";

const PAPER = "https://paper-api.alpaca.markets";
const clock = createFakeClock(new Date("2026-12-14T15:00:00Z"));

// Each entry: [label, value]. All must be refused.
const BAD: [string, string | undefined][] = [
  ["live host", "https://api.alpaca.markets"],
  ["live host with path", "https://api.alpaca.markets/v2"],
  ["broker host", "https://broker-api.alpaca.markets"],
  ["http scheme", "http://paper-api.alpaca.markets"],
  ["suffix look-alike", "https://paper-api.alpaca.markets.evil.com"],
  ["suffix with hyphen", "https://paper-api.alpaca.markets-evil.com"],
  ["name only in path", "https://evil.com/paper-api.alpaca.markets"],
  ["user-info trick", "https://paper-api.alpaca.markets@evil.com"],
  ["user-info on the real host", "https://user:pass@paper-api.alpaca.markets"],
  ["user only", "https://user@paper-api.alpaca.markets"],
  ["live host hidden behind user-info", "https://paper-api.alpaca.markets@api.alpaca.markets"],
  ["port 8443", "https://paper-api.alpaca.markets:8443"],
  ["port 80", "https://paper-api.alpaca.markets:80"],
  ["port 444", "https://paper-api.alpaca.markets:444"],
  ["prefix look-alike", "https://xpaper-api.alpaca.markets"],
  ["hyphen for dot", "https://paper-api-alpaca.markets"],
  ["missing s in markets", "https://paper-api.alpaca.market"],
  ["extra sub-domain in front", "https://evil.paper-api.alpaca.markets"],
  ["different TLD", "https://paper-api.alpaca.markets.io"],
  ["trailing dot", "https://paper-api.alpaca.markets."],
  ["percent-encoded dot", "https://paper-api.alpaca.markets%2eevil.com"],
  ["Cyrillic a", "https://paper-api.аlpaca.markets"],
  ["Cyrillic p", "https://рaper-api.alpaca.markets"],
  ["Greek omicron in markets", "https://paper-api.alpaca.marketοs"],
  ["ideographic full stop", "https://paper-api.alpaca.markets。evil.com"],
  ["line break inside the host", "https://paper-api.alpaca.markets\n.evil.com"],
  ["backslash then user-info", "https://paper-api.alpaca.markets\\@evil.com"],
  ["a path", "https://paper-api.alpaca.markets/v2"],
  ["a path that looks like the live host", "https://paper-api.alpaca.markets/api.alpaca.markets"],
  ["a query", "https://paper-api.alpaca.markets/?x=1"],
  ["a fragment", "https://paper-api.alpaca.markets/#a"],
  ["wrong scheme ftp", "ftp://paper-api.alpaca.markets"],
  ["wrong scheme wss", "wss://paper-api.alpaca.markets"],
  ["no scheme", "paper-api.alpaca.markets"],
  ["scheme-relative", "//paper-api.alpaca.markets"],
  ["blank", ""],
  ["spaces only", "   "],
  ["undefined", undefined],
  ["the word paper", "paper"],
  ["localhost", "http://localhost:3000"],
  ["IP address", "https://127.0.0.1"],
];

// The same address in other spellings. The URL that passes the check is the URL that gets requested.
const GOOD: [string, string][] = [
  ["exact", PAPER],
  ["trailing slash", `${PAPER}/`],
  ["upper case", "HTTPS://PAPER-API.ALPACA.MARKETS"],
  ["explicit default port", `${PAPER}:443`],
];

describe("[T-K1-01, T-K1-11] positive controls: the paper URL is accepted", () => {
  for (const [label, value] of GOOD) {
    it(`assertPaperBroker accepts ${label}`, () => expect(() => assertPaperBroker(value)).not.toThrow());
    it(`AlpacaBroker accepts ${label} and requests go to host paper-api.alpaca.markets only`, async () => {
      const m = mockFetch(() => json(ACCOUNT));
      const b = new AlpacaBroker({ clock, fetch: m.fetch, env: { ...ENV, ALPACA_BASE_URL: value } });
      await b.getAccount();
      expect(m.calls).toHaveLength(1);
      expect(m.calls[0].url.host).toBe("paper-api.alpaca.markets");
      expect(m.calls[0].url.protocol).toBe("https:");
      expect(m.calls[0].url.pathname).toBe("/v2/account"); // a trailing slash in the setting must not make "//v2/account"
      expect(m.calls[0].url.port).toBe("");
    });
  }
});

describe("[T-K1-02 to T-K1-13] look-alikes and live addresses are refused, with zero requests", () => {
  for (const [label, value] of BAD) {
    it(`assertPaperBroker refuses ${label}`, () => {
      expect(() => assertPaperBroker(value)).toThrow(ConfigError);
    });
    it(`AlpacaBroker constructor refuses ${label} and sends nothing`, () => {
      const m = mockFetch(() => json(ACCOUNT));
      const env: Record<string, string> = { ...ENV };
      if (value === undefined) delete env.ALPACA_BASE_URL; else env.ALPACA_BASE_URL = value;
      expect(() => new AlpacaBroker({ clock, fetch: m.fetch, env })).toThrow(ConfigError);
      expect(m.calls).toHaveLength(0);
    });
  }
  it("the refusal message never echoes the bad URL (it may hold a user:password)", () => {
    const secretish = "https://CANARY-user:CANARY-pass@paper-api.alpaca.markets";
    try { assertPaperBroker(secretish); expect.unreachable(); } catch (e) {
      expect((e as Error).message).not.toContain("CANARY");
      expect(String((e as Error).stack)).not.toContain("CANARY");
    }
  });
});

describe("[T-K1-16] no switch relaxes the guard", () => {
  const full: Record<string, string> = Object.fromEntries(REQUIRED_FOR_TRADING.map((n) => [n, "placeholder-value-123"]));
  Object.assign(full, {
    ALPACA_BASE_URL: PAPER, ALPACA_DATA_URL: "https://data.alpaca.markets",
    SYSTEM_EMAIL_ADDRESS: "sys@example.com", REPORT_TO_EMAIL: "r@example.com", KARTHIK_SENDER_EMAIL: "k@example.com", ADMIN_ALERT_EMAIL: "a@example.com",
    SMTP_PORT: "465", IMAP_PORT: "993", MAIL_IGNORE_BEFORE: "2026-12-12T00:00:00Z", APP_BASE_URL: "http://localhost:3000",
    CRON_SECRET: "c".repeat(40), PILOT_START_DATE: "2026-12-14", PILOT_END_DATE: "2026-12-18", APP_ENV: "local",
    TRADING_ENABLED: "false", DRY_RUN: "true", CLOSE_ALL_AT_PILOT_END: "true", SIMULATION_MODE: "false",
    AI_DAILY_BUDGET_USD: "1", AI_TOTAL_BUDGET_USD: "5", MAX_LLM_CALLS_PER_RUN: "50", MAX_ORDERS_PER_DAY: "100",
  });
  it("positive control: requireTradingEnv accepts the paper URL", () => {
    expect(() => requireTradingEnv(full)).not.toThrow();
  });
  for (const sw of [
    { SIMULATION_MODE: "true" }, { DRY_RUN: "true" }, { TRADING_ENABLED: "false" }, { DRY_RUN: "false", TRADING_ENABLED: "true" }, { APP_ENV: "test" },
  ]) {
    it(`live URL still refused with ${JSON.stringify(sw)}`, () => {
      expect(() => requireTradingEnv({ ...full, ...sw, ALPACA_BASE_URL: "https://api.alpaca.markets" })).toThrow(ConfigError);
    });
  }
  it("AlpacaBroker refuses while SIMULATION_MODE is true even with the paper URL (no hidden real client in simulation)", () => {
    expect(() => new AlpacaBroker({ clock, env: { ...ENV, SIMULATION_MODE: "true" } })).toThrow(ConfigError);
  });
});

describe("[T-K1-15] the check-env entry point refuses a live address", () => {
  const base: Record<string, string> = {};
  for (const n of REQUIRED_FOR_TRADING) base[n] = "CANARY-value-for-" + n;
  Object.assign(base, {
    ALPACA_DATA_URL: "https://data.alpaca.markets", SYSTEM_EMAIL_ADDRESS: "sys@example.com", REPORT_TO_EMAIL: "r@example.com",
    KARTHIK_SENDER_EMAIL: "k@example.com", ADMIN_ALERT_EMAIL: "a@example.com", SMTP_PORT: "465", IMAP_PORT: "993",
    MAIL_IGNORE_BEFORE: "2026-12-12T00:00:00Z", APP_BASE_URL: "http://localhost:3000", CRON_SECRET: "c".repeat(40),
    PILOT_START_DATE: "2026-12-14", PILOT_END_DATE: "2026-12-18", APP_ENV: "local", TRADING_ENABLED: "false", DRY_RUN: "true",
    CLOSE_ALL_AT_PILOT_END: "true", SIMULATION_MODE: "false", EXA_API_KEY: "", LANGFUSE_PUBLIC_KEY: "", LANGFUSE_SECRET_KEY: "", LANGFUSE_HOST: "",
    AI_DAILY_BUDGET_USD: "1", AI_TOTAL_BUDGET_USD: "5", MAX_LLM_CALLS_PER_RUN: "50", MAX_ORDERS_PER_DAY: "100",
  });
  const run = (url: string, extra: Record<string, string> = {}) =>
    spawnSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", "scripts/check-env.ts"], {
      cwd: process.cwd(), encoding: "utf8", env: { PATH: process.env.PATH ?? "", ...base, ALPACA_BASE_URL: url, ...extra } as unknown as NodeJS.ProcessEnv, timeout: 60_000,
    });
  it("positive control: paper URL passes the guard and exits 0", () => {
    const r = run(PAPER);
    expect(r.stdout).toContain("paper-URL guard              PASS");
    expect(r.status).toBe(0);
  });
  for (const [url, extra] of [
    ["https://api.alpaca.markets", {}], ["https://api.alpaca.markets", { SIMULATION_MODE: "true" }],
    ["https://api.alpaca.markets", { DRY_RUN: "true", TRADING_ENABLED: "false" }], ["https://paper-api.alpaca.markets.evil.com", {}],
    ["http://paper-api.alpaca.markets", {}],
  ] as [string, Record<string, string>][]) {
    it(`live or look-alike ${url} ${JSON.stringify(extra)}: exit non-zero, no URL printed`, () => {
      const r = run(url, extra);
      expect(r.status).not.toBe(0);
      expect(r.stdout).toContain("paper-URL guard              FAIL");
      expect(r.stdout + r.stderr).not.toContain("evil.com");
      expect(r.stdout + r.stderr).not.toContain("api.alpaca.markets");
    });
  }
});

describe("[T-K1-17] the adapter itself enforces the address", () => {
  it("the stored address cannot be swapped after construction (requests still go to paper)", async () => {
    const m = mockFetch(() => json(ACCOUNT));
    const b = new AlpacaBroker({ clock, fetch: m.fetch, env: ENV });
    for (const k of ["base", "#base", "baseUrl", "baseURL", "url", "origin", "_base", "data", "#data"]) {
      try { (b as unknown as Record<string, unknown>)[k] = "https://api.alpaca.markets"; } catch { /* frozen is fine */ }
    }
    // Changing the env afterwards must not matter either.
    const env = { ...ENV };
    const b2 = new AlpacaBroker({ clock, fetch: m.fetch, env });
    env.ALPACA_BASE_URL = "https://api.alpaca.markets";
    await b.getAccount();
    await b2.getAccount();
    expect(m.calls.map((c) => c.url.origin)).toEqual([PAPER, PAPER]);
  });
  it("keys are sent only to the paper host and the data host (never to an unknown host)", async () => {
    const m = mockFetch((c) => (c.url.pathname === "/v2/stocks/trades/latest" ? json({ trades: { AAPL: { p: 1, t: "2026-12-14T15:00:00Z" } } }) : json(ACCOUNT)));
    const b = new AlpacaBroker({ clock, fetch: m.fetch, env: ENV });
    await b.getAccount();
    await b.getLatestPrices(["AAPL"]);
    const hosts = new Set(m.calls.map((c) => c.url.host));
    expect([...hosts].sort()).toEqual(["data.alpaca.markets", "paper-api.alpaca.markets"]);
  });
});

describe("[T-K1-19] data host", () => {
  it("exact data host accepted", () => {
    expect(() => new AlpacaBroker({ clock, env: { ...ENV, ALPACA_DATA_URL: "https://data.alpaca.markets" } })).not.toThrow();
    expect(() => new AlpacaBroker({ clock, env: { ...ENV, ALPACA_DATA_URL: "https://data.alpaca.markets/" } })).not.toThrow();
  });
  for (const v of ["https://data.alpaca.markets.evil.com", "http://data.alpaca.markets", "https://data.alpaca.markets@evil.com", "https://data.alpaca.markets:8443",
    "https://api.alpaca.markets", "https://paper-api.alpaca.markets", "https://data.alpaca.markets/v2", "", "   "]) {
    it(`refuses ${JSON.stringify(v)}`, () => {
      expect(() => new AlpacaBroker({ clock, env: { ...ENV, ALPACA_DATA_URL: v } })).toThrow(ConfigError);
    });
  }
});
