// The LlmClient core (spec Part 7.5 item 3, 7.7 Gemini row, 10.2; docs/ARCHITECTURE.md section 3.5).
// One code path for the real Gemini client and the FakeLlmClient: only the transport differs,
// so the spend cap, call cap, retries, fallback model, repair retry and logging are tested once.
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "@/lib/db/schema";
import type { Brakes } from "@/lib/config/env";
import type { Clock } from "@/lib/market/types";
import { RETRY_POLICIES, TIMEOUTS_MS, withRetry } from "@/lib/jobs/retry";
import { AppError, BudgetExceededError, RateLimitedError, TimeoutError } from "@/lib/safety/errors";
import { costUsd, estimateTokens, PRICING_SOURCE_DATE } from "./pricing";
import type { LlmClient, LlmFailure, LlmRequest, LlmResult, LlmStage, ModelTier } from "./types";

export type LlmDb = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface TransportCall {
  stage: LlmStage;
  model: string;
  system: string;
  input: string;
  jsonSchema: Record<string, unknown>;
  maxOutputTokens: number;
  timeoutMs: number;
}
export interface TransportReply { text: string; tokensIn: number; tokensOut: number }
/** One HTTP call, no retries. Throws only AppError subclasses (TimeoutError, RateLimitedError, ...). */
export type Transport = (call: TransportCall) => Promise<TransportReply>;

export interface LlmClientDeps {
  db: LlmDb;
  clock: Clock;
  transport: Transport;
  models: Record<ModelTier, string>; // GEMINI_MODEL_FAST / GEMINI_MODEL_SMART
  /** From readBrakes(): `state.ok ? state.brakes : null`. Null (a blank or invalid brake) refuses every call (decision B). */
  brakes: Brakes | null;
  jobRunId?: number | null; // llm_calls.run_id (FK to job_runs)
  random?: () => number; // retry jitter; tests pass () => 0
}

/** Bad replies are echoed back in the repair call only up to this many characters. */
const MAX_ECHO_CHARS = 8_000;

type Attempt<T> = { parsed: { ok: true; data: T } | { ok: false; issues: string }; text: string; callId: string; model: string; cost: number };
type Refusal = "budget" | "call_cap";

export function createLlmClient(deps: LlmClientDeps): LlmClient {
  const callsPerRun = new Map<string, number>(); // attempts sent, per run (one decide cycle = one run)
  let reservedUsd = 0; // worst case of calls in flight, so parallel calls cannot overshoot together

  async function spentUsd(): Promise<{ day: number; total: number }> {
    const now = deps.clock.now();
    const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
    const c = schema.llm_calls;
    const [r] = await deps.db
      .select({
        day: sql<string>`coalesce(sum(${c.cost_usd}) filter (where ${c.at} >= ${dayStart}::timestamptz), 0)`,
        total: sql<string>`coalesce(sum(${c.cost_usd}), 0)`,
      })
      .from(c);
    return { day: Number(r.day), total: Number(r.total) };
  }

  async function log(req: LlmRequest<unknown>, model: string, status: string, v: { tokensIn?: number; tokensOut?: number; cost?: number; latencyMs?: number; output?: unknown } = {}): Promise<string> {
    const [row] = await deps.db
      .insert(schema.llm_calls)
      .values({
        run_id: deps.jobRunId ?? null,
        stage: req.stage,
        prompt_version: `${req.promptName}@${req.promptVersion}`,
        prompt_name: req.promptName,
        output_json: v.output ?? null,
        model,
        tokens_in: v.tokensIn ?? 0,
        tokens_out: v.tokensOut ?? 0,
        cost_usd: v.cost ?? 0,
        latency_ms: v.latencyMs ?? null,
        status,
        at: deps.clock.now(),
        pricing_source_date: PRICING_SOURCE_DATE,
      })
      .returning({ id: schema.llm_calls.id });
    return String(row.id);
  }

  const refuse = (why: Refusal) => new BudgetExceededError("gemini", `AI call refused: ${why}`, { code: why === "budget" ? "LLM_BUDGET" : "LLM_CALL_CAP" });

  /** One try against one model: caps first, then the call, then one llm_calls row. */
  async function attempt<T>(req: LlmRequest<T>, model: string, timeoutMs: number, input: string): Promise<Attempt<T>> {
    const b = deps.brakes;
    const worst = costUsd(model, estimateTokens(req.system + input), req.maxOutputTokens);
    if (!b || worst === null) {
      await log(req, model, "refused_budget");
      throw refuse("budget");
    }
    const used = callsPerRun.get(req.runId) ?? 0;
    if (used >= b.maxLlmCallsPerRun) {
      await log(req, model, "refused_call_cap");
      throw refuse("call_cap");
    }
    const spent = await spentUsd();
    if (spent.day + reservedUsd + worst > b.aiDailyBudgetUsd || spent.total + reservedUsd + worst > b.aiTotalBudgetUsd) {
      await log(req, model, "refused_budget");
      throw refuse("budget");
    }
    callsPerRun.set(req.runId, used + 1);
    reservedUsd += worst;
    const t0 = performance.now();
    const jsonSchema = toGeminiSchema(req.schema);
    try {
      const reply = await deps.transport({ stage: req.stage, model, system: req.system, input, jsonSchema, maxOutputTokens: req.maxOutputTokens, timeoutMs });
      const latencyMs = Math.round(performance.now() - t0);
      const cost = costUsd(model, reply.tokensIn, reply.tokensOut) ?? worst;
      const parsed = parseReply(reply.text, req.schema);
      const callId = await log(req, model, parsed.ok ? "ok" : "invalid_output", { tokensIn: reply.tokensIn, tokensOut: reply.tokensOut, cost, latencyMs, output: parsed.ok ? parsed.data : undefined });
      return { parsed, text: reply.text, callId, model, cost };
    } catch (err) {
      // A timed-out call may still be billed, so it is charged at its worst case (the cap stays safe).
      await log(req, model, statusOf(err), { cost: err instanceof TimeoutError ? worst : 0, latencyMs: Math.round(performance.now() - t0) });
      throw err;
    } finally {
      reservedUsd -= worst;
    }
  }

  /** Up to 4 tries on the asked model, then up to 4 on the other one (spec 7.7). */
  async function withFallback<T>(req: LlmRequest<T>, input: string): Promise<Attempt<T> | { failed: LlmFailure }> {
    let last: unknown;
    for (const tier of [req.tier, req.tier === "fast" ? "smart" : "fast"] as const) {
      const timeoutMs = tier === "fast" ? TIMEOUTS_MS.geminiFast : TIMEOUTS_MS.geminiSmart;
      try {
        return await withRetry(() => attempt(req, deps.models[tier], timeoutMs, input), RETRY_POLICIES.gemini, { clock: deps.clock, random: deps.random });
      } catch (err) {
        if (err instanceof BudgetExceededError) return { failed: err.code === "LLM_CALL_CAP" ? "call_cap" : "budget" };
        last = err;
      }
    }
    // Still "too busy" at the end: the work is queued, never dropped (spec 10.2).
    return { failed: last instanceof RateLimitedError ? "queued" : "unavailable" };
  }

  return {
    async generateJson<T>(req: LlmRequest<T>): Promise<LlmResult<T>> {
      const first = await withFallback(req, req.input);
      if ("failed" in first) return { ok: false, reason: first.failed };
      let spent = first.cost;
      if (first.parsed.ok) return { ok: true, data: first.parsed.data, callId: first.callId, model: first.model, costUsd: spent };

      // The one repair retry: same request, plus the bad reply and what was wrong with it.
      const repairInput = `${req.input}\n\n<previous_output>\n${first.text.slice(0, MAX_ECHO_CHARS)}\n</previous_output>\n<validation_errors>\n${first.parsed.issues}\n</validation_errors>\nYour previous output did not match the required JSON schema. Return corrected JSON only, using only the data above.`;
      const second = await withFallback(req, repairInput);
      if ("failed" in second) return { ok: false, reason: second.failed, callId: first.callId };
      spent += second.cost;
      if (second.parsed.ok) return { ok: true, data: second.parsed.data, callId: second.callId, model: second.model, costUsd: spent };
      return { ok: false, reason: "invalid_output", callId: second.callId }; // drop the item, never guess (7.7)
    },
  };
}

function parseReply<T>(text: string, zschema: z.ZodType<T>): Attempt<T>["parsed"] {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, issues: "The output was not valid JSON." };
  }
  const r = zschema.safeParse(json);
  return r.success ? { ok: true, data: r.data } : { ok: false, issues: z.prettifyError(r.error).slice(0, 2_000) };
}

function statusOf(err: unknown): string {
  if (err instanceof RateLimitedError) return "rate_limited";
  if (err instanceof TimeoutError) return "timeout";
  if (err instanceof AppError) return err.retryClass === "temporary" ? "server_error" : "refused";
  return "error";
}

/** Zod schema to the JSON Schema subset Gemini reads (`responseJsonSchema`). */
export function toGeminiSchema(zschema: z.ZodType): Record<string, unknown> {
  const { $schema: _drop, ...rest } = z.toJSONSchema(zschema, { io: "output", unrepresentable: "any" }) as Record<string, unknown>;
  void _drop;
  return rest;
}
