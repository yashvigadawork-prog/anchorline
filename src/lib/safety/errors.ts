// Shared typed errors (spec Part 7.7, docs/ARCHITECTURE.md section 3.1).
// Every outside-service adapter throws only these. A message or safeDetail never holds a
// secret, a key, a connection string or a full email address. `cause` is never logged.

/**
 * temporary: trying again may help (timeout, 429, 5xx).
 * permanent: trying again will not help (refused, not found, bad shape, config, brake).
 * unknown_outcome: the call may have taken effect (an order submit that timed out).
 *   Never retried blindly: the gate looks the order up by client order ID first (Part 7.6).
 */
export type RetryClass = "temporary" | "permanent" | "unknown_outcome";

export type Service =
  | "alpaca" | "gemini" | "news" | "fetch" | "mail" | "db" | "config" | "safety" | "state";

export type SafeDetail = Record<string, string | number | boolean>;
type ErrorOpts = { code?: string; safeDetail?: SafeDetail; cause?: unknown };

export abstract class AppError extends Error {
  abstract readonly retryClass: RetryClass;
  readonly code: string;
  readonly safeDetail?: SafeDetail;
  constructor(readonly service: Service, message: string, opts: ErrorOpts = {}) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = new.target.name; // debugging only: a minified build may shorten it, so never branch on it
    this.code = opts.code ?? `${service.toUpperCase()}_ERROR`; // callers should pass a stable code, e.g. ALPACA_TIMEOUT
    this.safeDetail = opts.safeDetail;
  }
}

export class TimeoutError extends AppError { readonly retryClass: RetryClass = "temporary"; }
export class UpstreamServerError extends AppError { readonly retryClass: RetryClass = "temporary"; } // 5xx, network reset
export class ConcurrentUpdateError extends AppError { readonly retryClass: RetryClass = "temporary"; } // compare-and-set lost

export class RateLimitedError extends AppError { // HTTP 429 "too busy"
  readonly retryClass: RetryClass = "temporary";
  readonly retryAfterMs?: number;
  constructor(service: Service, message: string, opts: ErrorOpts & { retryAfterMs?: number } = {}) {
    super(service, message, opts);
    this.retryAfterMs = opts.retryAfterMs;
  }
}

/** An order submit whose reply was lost (timeout, connection drop). Look up by client order ID before anything else. */
export class OrderOutcomeUnknownError extends AppError { readonly retryClass: RetryClass = "unknown_outcome"; }

export class RefusedError extends AppError { readonly retryClass: RetryClass = "permanent"; } // 400/401/403/422, broker rejection, login refused
export class NotFoundError extends AppError { readonly retryClass: RetryClass = "permanent"; }
export class ResponseShapeError extends AppError { readonly retryClass: RetryClass = "permanent"; } // Zod check of a reply failed
export class ConfigError extends AppError { readonly retryClass: RetryClass = "permanent"; } // missing env, missing brake, non-paper URL
export class BudgetExceededError extends AppError { readonly retryClass: RetryClass = "permanent"; } // spend cap, call cap
export class InvalidTransitionError extends AppError { readonly retryClass: RetryClass = "permanent"; } // not in a transition table

/** The order gate refused. `rule` is the gate rule ID (Step 3 defines the list; kept as text here). */
export class GateRefusedError extends AppError {
  readonly retryClass: RetryClass = "permanent";
  constructor(readonly rule: string, message: string, opts: ErrorOpts = {}) {
    super("safety", message, opts);
  }
}

/** A brake is tripped. Permanent until a person resets it. */
export class BrakeTrippedError extends AppError {
  readonly retryClass: RetryClass = "permanent";
  constructor(readonly brake: string, message: string, opts: ErrorOpts = {}) {
    super("safety", message, opts);
  }
}

/** Maps an HTTP status to the error class (Part 7.7). Shared by every HTTP adapter. */
export function errorFromHttpStatus(
  service: Service, status: number, opts: ErrorOpts & { retryAfterMs?: number } = {},
): AppError {
  const msg = `${service} replied HTTP ${status}`;
  const o = {
    ...opts,
    code: opts.code ?? `${service.toUpperCase()}_HTTP_${status}`,
    safeDetail: { ...opts.safeDetail, httpStatus: status },
  };
  if (status === 408 || status === 504) return new TimeoutError(service, msg, o);
  if (status === 429) return new RateLimitedError(service, msg, o);
  if (status >= 500) return new UpstreamServerError(service, msg, o);
  if (status === 404) return new NotFoundError(service, msg, o);
  return new RefusedError(service, msg, o);
}
