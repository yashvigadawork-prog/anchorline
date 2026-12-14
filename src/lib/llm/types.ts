// LlmClient contract (spec Part 6.2, 7.5 item 3, 7.7, 10; docs/ARCHITECTURE.md section 3.5).
// The AI proposes, code decides: the client returns checked JSON only. It has no tools.
import type { ZodType } from "zod";

export type LlmStage = "extract" | "decide" | "compliance" | "report" | "email" | "judge" | "yesno";
export type ModelTier = "fast" | "smart"; // GEMINI_MODEL_FAST / GEMINI_MODEL_SMART

export interface LlmRequest<T> {
  stage: LlmStage;
  promptName: string;
  promptVersion: string;
  tier: ModelTier;
  system: string;
  input: string; // untrusted outside text goes inside tags in here, never in `system`
  schema: ZodType<T>; // the reply must pass it, after at most one repair retry
  runId: string; // one decide cycle = one run (ARCHITECTURE section 10); counts toward MAX_LLM_CALLS_PER_RUN
  maxOutputTokens: number; // used for the worst-case cost check before the call
}

/** Why no data came back. None of these throw: callers fall back (no new entries, template report). */
export type LlmFailure =
  | "budget" // AI_DAILY_BUDGET_USD or AI_TOTAL_BUDGET_USD could be crossed, or a brake value is missing
  | "call_cap" // MAX_LLM_CALLS_PER_RUN reached
  | "invalid_output" // still invalid after the one repair retry
  | "unavailable" // both models failed after retries
  | "queued"; // still 429 "too busy" at the end

export type LlmResult<T> =
  | { ok: true; data: T; callId: string; model: string; costUsd: number }
  | { ok: false; reason: LlmFailure; callId?: string };

export interface LlmClient {
  /** Never throws for AI failures. Every attempt writes an llm_calls row. */
  generateJson<T>(req: LlmRequest<T>): Promise<LlmResult<T>>;
}
