// Retry policy (spec Part 7.4, 7.7; docs/ARCHITECTURE.md section 3.2).
// Waits grow 1 s, 2 s, 4 s (doubling) plus 0 to 250 ms random. Only `temporary` errors are retried:
// `permanent` will fail again and `unknown_outcome` (a lost order reply) must be looked up, never re-sent blindly.
import { AppError, RateLimitedError } from "@/lib/safety/errors";
import type { Clock } from "@/lib/market/types";

export interface RetryPolicy {
  readonly maxAttempts: number; // total tries, first one included
  readonly baseDelayMs: number; // wait after the first failure; doubles each time
}

export const MAX_JITTER_MS = 250;
/** Ceiling on any single wait, including a server's Retry-After, so a stage stays inside its time budget. */
export const MAX_WAIT_MS = 8_000;

/** One row per line of the Part 7.7 table. Order submits are NOT here: the gate owns them (lookup first). */
export const RETRY_POLICIES = {
  alpacaRead: { maxAttempts: 4, baseDelayMs: 1_000 }, // 1 + 3 retries
  exitSubmit: { maxAttempts: 4, baseDelayMs: 1_000 }, // per run; the next monitor run tries again
  gemini: { maxAttempts: 4, baseDelayMs: 1_000 }, // per model; then the other model once more
  newsSource: { maxAttempts: 3, baseDelayMs: 1_000 }, // 1 + 2 retries, then next source
  linkCheck: { maxAttempts: 2, baseDelayMs: 1_000 }, // 1 + 1 retry, then Firecrawl
  reportSend: { maxAttempts: 5, baseDelayMs: 1_000 }, // 1 + 4 retries
  db: { maxAttempts: 3, baseDelayMs: 500 }, // waits 0.5 s, 1 s
} as const satisfies Record<string, RetryPolicy>;

/** Buy submit: at most 3 sends of the same client order ID, each after a lookup returned "not found" (7.7). */
export const BUY_SUBMIT_MAX_ATTEMPTS = 3;

/** Timeouts per outside call, in ms (PROPOSAL, ARCHITECTURE 3.2; tune in Steps 2 to 5). */
export const TIMEOUTS_MS = {
  alpaca: 10_000,
  geminiFast: 30_000,
  geminiSmart: 60_000,
  newsSource: 10_000,
  pageFetch: 10_000,
  firecrawl: 30_000,
  smtp: 20_000,
  imap: 30_000,
  db: 10_000,
} as const;

/** Wait before try number `failedAttempt + 1`. `failedAttempt` starts at 1. `random` returns [0, 1). */
export function backoffDelayMs(policy: RetryPolicy, failedAttempt: number, random: () => number = Math.random): number {
  if (!Number.isInteger(failedAttempt) || failedAttempt < 1) throw new RangeError("failedAttempt must be an integer >= 1");
  const jitter = Math.floor(Math.min(Math.max(random(), 0), 0.999999) * (MAX_JITTER_MS + 1));
  return Math.min(policy.baseDelayMs * 2 ** (failedAttempt - 1) + jitter, MAX_WAIT_MS);
}

/** True only for a temporary AppError with tries left. Unknown errors are not retried (safe default). */
export function shouldRetry(err: unknown, failedAttempt: number, policy: RetryPolicy): boolean {
  return failedAttempt < policy.maxAttempts && err instanceof AppError && err.retryClass === "temporary";
}

/**
 * Runs `fn` up to policy.maxAttempts times. Waits use clock.sleep, so a FakeClock makes tests instant.
 * A 429 with Retry-After waits the longer of the backoff and the server's ask (capped at MAX_WAIT_MS).
 * Throws the last error unchanged. The caller sets each try's timeout (TIMEOUTS_MS) inside `fn`.
 */
export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  policy: RetryPolicy,
  ctx: { clock: Clock; random?: () => number },
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (!shouldRetry(err, attempt, policy)) throw err;
      const asked = err instanceof RateLimitedError ? (err.retryAfterMs ?? 0) : 0;
      await ctx.clock.sleep(Math.min(Math.max(backoffDelayMs(policy, attempt, ctx.random), asked), MAX_WAIT_MS));
    }
  }
}
