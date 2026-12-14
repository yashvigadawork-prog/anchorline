import { describe, expect, it } from "vitest";
import { getHealth, type HealthDeps } from "@/lib/jobs/health";

const now = () => new Date("2026-12-12T10:00:00Z");
const never = async () => { throw new Error("must not be called"); };
const deps = (over: Partial<HealthDeps>): HealthDeps => ({ env: {}, now, readJobs: never, pingBroker: never, ...over });

describe("getHealth", () => {
  it("blank config reports not_configured and never calls DB or broker", async () => {
    const h = await getHealth(deps({}));
    expect(h).toEqual({ status: "ok", appEnv: "local", time: "2026-12-12T10:00:00.000Z", database: "not_configured", broker: "not_configured", jobs: [] });
  });
  it("simulation mode never pings Alpaca", async () => {
    const h = await getHealth(deps({ env: { SIMULATION_MODE: "true", ALPACA_KEY_ID: "k", ALPACA_SECRET_KEY: "s" } }));
    expect(h.broker).toBe("not_configured");
  });
  it("ok path returns jobs", async () => {
    const jobs = [{ name: "decide", lastStatus: "succeeded", lastRunAt: "2026-12-12T09:00:00.000Z" }];
    const h = await getHealth(deps({
      env: { DATABASE_URL_READONLY: "x", ALPACA_KEY_ID: "k", ALPACA_SECRET_KEY: "s", APP_ENV: "test" },
      readJobs: async () => jobs, pingBroker: async () => {},
    }));
    expect(h).toMatchObject({ status: "ok", appEnv: "test", database: "ok", broker: "ok", jobs });
  });
  it("errors are reported as the word error, with no error text", async () => {
    const h = await getHealth(deps({
      env: { DATABASE_URL_READONLY: "x", ALPACA_KEY_ID: "k", ALPACA_SECRET_KEY: "s" },
      readJobs: async () => { throw new Error("postgres://user:pw@host/db"); },
      pingBroker: async () => { throw new Error("secret-key-123"); },
    }));
    expect(h).toMatchObject({ status: "degraded", database: "error", broker: "error", jobs: [] });
    expect(JSON.stringify(h)).not.toMatch(/postgres|secret|host/);
  });
});
