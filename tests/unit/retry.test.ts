import { describe, expect, it } from "vitest";
import {
  backoffDelayMs, MAX_JITTER_MS, MAX_WAIT_MS, RETRY_POLICIES, shouldRetry, withRetry, type RetryPolicy,
} from "@/lib/jobs/retry";
import {
  BrakeTrippedError, BudgetExceededError, ConcurrentUpdateError, ConfigError, errorFromHttpStatus, GateRefusedError,
  InvalidTransitionError, NotFoundError, OrderOutcomeUnknownError, RateLimitedError, RefusedError, ResponseShapeError,
  TimeoutError, UpstreamServerError,
} from "@/lib/safety/errors";
import type { Clock } from "@/lib/market/types";

const p4: RetryPolicy = { maxAttempts: 4, baseDelayMs: 1_000 };

function fakeClock(): Clock & { slept: number[]; t: number } {
  const c = {
    t: 0,
    slept: [] as number[],
    now: () => new Date(c.t),
    sleep: async (ms: number) => { c.slept.push(ms); c.t += ms; },
  };
  return c;
}

/** fn that fails with the given errors in order, then returns "ok". */
function failing(errors: unknown[]) {
  const calls: number[] = [];
  const fn = async (attempt: number) => {
    calls.push(attempt);
    const e = errors[attempt - 1];
    if (e !== undefined) throw e;
    return "ok";
  };
  return { fn, calls };
}

const temp = () => new TimeoutError("alpaca", "timeout");

describe("backoffDelayMs", () => {
  it("waits 1 s, 2 s, 4 s with no jitter (Part 7.7)", () => {
    expect([1, 2, 3].map((a) => backoffDelayMs(p4, a, () => 0))).toEqual([1_000, 2_000, 4_000]);
  });
  it("adds at most MAX_JITTER_MS of jitter", () => {
    expect(backoffDelayMs(p4, 1, () => 0.999999)).toBe(1_000 + MAX_JITTER_MS);
    expect(backoffDelayMs(p4, 1, () => 0.5)).toBe(1_000 + Math.floor(0.5 * (MAX_JITTER_MS + 1)));
  });
  it("clamps a bad random source into range", () => {
    expect(backoffDelayMs(p4, 1, () => -3)).toBe(1_000);
    expect(backoffDelayMs(p4, 1, () => 7)).toBe(1_000 + MAX_JITTER_MS);
  });
  it("never waits more than MAX_WAIT_MS", () => {
    expect(backoffDelayMs(p4, 4, () => 0.99)).toBe(MAX_WAIT_MS);
    expect(backoffDelayMs(p4, 30, () => 0)).toBe(MAX_WAIT_MS);
  });
  it("db policy waits 0.5 s then 1 s", () => {
    expect([1, 2].map((a) => backoffDelayMs(RETRY_POLICIES.db, a, () => 0))).toEqual([500, 1_000]);
  });
  it.each([0, -1, 1.5, Number.NaN])("rejects failedAttempt %s", (a) => {
    expect(() => backoffDelayMs(p4, a)).toThrow(RangeError);
  });
});

describe("shouldRetry", () => {
  it.each([
    new TimeoutError("alpaca", "x"),
    new RateLimitedError("gemini", "x"),
    new UpstreamServerError("news", "x"),
    new ConcurrentUpdateError("state", "x"),
  ])("retries temporary %s while tries remain", (e) => {
    expect(shouldRetry(e, 1, p4)).toBe(true);
    expect(shouldRetry(e, 3, p4)).toBe(true);
    expect(shouldRetry(e, 4, p4)).toBe(false);
  });
  it.each([
    new RefusedError("alpaca", "x"),
    new NotFoundError("fetch", "x"),
    new ResponseShapeError("alpaca", "x"),
    new ConfigError("config", "x"),
    new BudgetExceededError("gemini", "x"),
    new InvalidTransitionError("state", "x"),
    new GateRefusedError("G3", "x"),
    new BrakeTrippedError("order_breaker", "x"),
    new OrderOutcomeUnknownError("alpaca", "x"),
  ])("never retries %s", (e) => {
    expect(shouldRetry(e, 1, p4)).toBe(false);
  });
  it.each([new Error("plain"), "string", null, undefined, { retryClass: "temporary" }])(
    "never retries a non-AppError (%s)",
    (e) => expect(shouldRetry(e, 1, p4)).toBe(false),
  );
});

describe("withRetry", () => {
  it("returns at once on success without sleeping", async () => {
    const clock = fakeClock();
    const { fn, calls } = failing([]);
    await expect(withRetry(fn, p4, { clock })).resolves.toBe("ok");
    expect(calls).toEqual([1]);
    expect(clock.slept).toEqual([]);
  });

  it("recovers after temporary failures and waits 1, 2 s", async () => {
    const clock = fakeClock();
    const { fn, calls } = failing([temp(), temp()]);
    await expect(withRetry(fn, p4, { clock, random: () => 0 })).resolves.toBe("ok");
    expect(calls).toEqual([1, 2, 3]);
    expect(clock.slept).toEqual([1_000, 2_000]);
  });

  it("stops after maxAttempts and throws the last error unchanged", async () => {
    const clock = fakeClock();
    const last = temp();
    const { fn, calls } = failing([temp(), temp(), temp(), last, temp()]);
    await expect(withRetry(fn, p4, { clock, random: () => 0 })).rejects.toBe(last);
    expect(calls).toEqual([1, 2, 3, 4]);
    expect(clock.slept).toEqual([1_000, 2_000, 4_000]);
  });

  it("does not retry a permanent error", async () => {
    const clock = fakeClock();
    const e = new RefusedError("alpaca", "refused");
    const { fn, calls } = failing([e]);
    await expect(withRetry(fn, p4, { clock })).rejects.toBe(e);
    expect(calls).toEqual([1]);
    expect(clock.slept).toEqual([]);
  });

  it("does not re-send after an unknown outcome (irreversible line, Part 7.6)", async () => {
    const clock = fakeClock();
    const e = new OrderOutcomeUnknownError("alpaca", "reply lost");
    const { fn, calls } = failing([e]);
    await expect(withRetry(fn, p4, { clock })).rejects.toBe(e);
    expect(calls).toEqual([1]);
  });

  it("stops at a permanent error that follows a temporary one", async () => {
    const clock = fakeClock();
    const e = new ResponseShapeError("alpaca", "bad shape");
    const { fn, calls } = failing([temp(), e]);
    await expect(withRetry(fn, p4, { clock, random: () => 0 })).rejects.toBe(e);
    expect(calls).toEqual([1, 2]);
  });

  it("honours a longer Retry-After on 429, capped at MAX_WAIT_MS", async () => {
    const clock = fakeClock();
    const { fn } = failing([
      new RateLimitedError("gemini", "busy", { retryAfterMs: 3_000 }),
      new RateLimitedError("gemini", "busy", { retryAfterMs: 60_000 }),
      new RateLimitedError("gemini", "busy", { retryAfterMs: 10 }),
    ]);
    await withRetry(fn, p4, { clock, random: () => 0 });
    expect(clock.slept).toEqual([3_000, MAX_WAIT_MS, 4_000]);
  });

  it("maxAttempts 1 means a single try", async () => {
    const clock = fakeClock();
    const { fn, calls } = failing([temp()]);
    await expect(withRetry(fn, { maxAttempts: 1, baseDelayMs: 1_000 }, { clock })).rejects.toBeInstanceOf(TimeoutError);
    expect(calls).toEqual([1]);
  });

  it.each(Object.entries(RETRY_POLICIES))("policy %s makes exactly maxAttempts tries", async (_name, policy) => {
    const clock = fakeClock();
    const { fn, calls } = failing(Array.from({ length: 10 }, temp));
    await expect(withRetry(fn, policy, { clock })).rejects.toBeInstanceOf(TimeoutError);
    expect(calls).toHaveLength(policy.maxAttempts);
    expect(clock.slept).toHaveLength(policy.maxAttempts - 1);
    expect(Math.max(...clock.slept)).toBeLessThanOrEqual(MAX_WAIT_MS);
  });
});

describe("Part 7.7 policy table", () => {
  it("matches the spec's try counts", () => {
    expect(RETRY_POLICIES.alpacaRead.maxAttempts).toBe(4); // retry up to 3 times
    expect(RETRY_POLICIES.exitSubmit.maxAttempts).toBe(4); // retry up to 3 times in the run
    expect(RETRY_POLICIES.gemini.maxAttempts).toBe(4); // 4 tries
    expect(RETRY_POLICIES.newsSource.maxAttempts).toBe(3); // retry twice
    expect(RETRY_POLICIES.linkCheck.maxAttempts).toBe(2); // retry once
    expect(RETRY_POLICIES.reportSend.maxAttempts).toBe(5); // retry up to 4 times
  });
});

describe("errorFromHttpStatus", () => {
  it.each([
    [408, TimeoutError, "temporary"],
    [504, TimeoutError, "temporary"],
    [429, RateLimitedError, "temporary"],
    [500, UpstreamServerError, "temporary"],
    [503, UpstreamServerError, "temporary"],
    [404, NotFoundError, "permanent"],
    [400, RefusedError, "permanent"],
    [401, RefusedError, "permanent"],
    [403, RefusedError, "permanent"],
    [422, RefusedError, "permanent"],
  ] as const)("HTTP %i -> %o (%s)", (status, cls, retryClass) => {
    const e = errorFromHttpStatus("alpaca", status);
    expect(e).toBeInstanceOf(cls);
    expect(e.retryClass).toBe(retryClass);
    expect(e.code).toBe(`ALPACA_HTTP_${status}`);
    expect(e.safeDetail).toEqual({ httpStatus: status });
  });
  it("keeps Retry-After on 429", () => {
    const e = errorFromHttpStatus("gemini", 429, { retryAfterMs: 2_000 });
    expect((e as RateLimitedError).retryAfterMs).toBe(2_000);
  });
});
