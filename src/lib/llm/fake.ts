// FakeLlmClient for simulation and tests (docs/ARCHITECTURE.md section 3.5).
// Only the transport is fake: caps, retries, fallback, repair and llm_calls logging are the real code.
import { RateLimitedError, RefusedError, TimeoutError, UpstreamServerError } from "@/lib/safety/errors";
import { createLlmClient, type LlmClientDeps, type Transport, type TransportCall } from "./client";
import type { LlmClient, LlmStage } from "./types";

export type FakeReply =
  | { json: unknown; tokensIn?: number; tokensOut?: number } // a valid-looking reply (the schema still checks it)
  | { text: string } // raw text, e.g. broken JSON
  | { fail: "429" | "5xx" | "timeout" | "400" };

export interface FakeScript {
  /** Used first, one entry per call, in order (scripted failures). */
  queue?: FakeReply[];
  /** Then the reply per stage; a function can look at the input (the "input key"). */
  byStage?: Partial<Record<LlmStage, unknown | ((call: TransportCall) => unknown)>>;
}

export function fakeTransport(script: FakeScript, calls: TransportCall[] = []): Transport {
  const queue = [...(script.queue ?? [])];
  return async (call) => {
    calls.push(call);
    const next = queue.shift();
    if (next && "fail" in next) {
      const d = { safeDetail: { model: call.model } };
      if (next.fail === "429") throw new RateLimitedError("gemini", "fake 429", d);
      if (next.fail === "5xx") throw new UpstreamServerError("gemini", "fake 503", d);
      if (next.fail === "timeout") throw new TimeoutError("gemini", "fake timeout", d);
      throw new RefusedError("gemini", "fake 400", d);
    }
    if (next && "text" in next) return { text: next.text, tokensIn: 100, tokensOut: 50 };
    if (next) return { text: JSON.stringify(next.json), tokensIn: next.tokensIn ?? 100, tokensOut: next.tokensOut ?? 50 };
    const r = script.byStage?.[call.stage];
    if (r === undefined) throw new RefusedError("gemini", `fake: no script for stage ${call.stage}`);
    return { text: JSON.stringify(typeof r === "function" ? r(call) : r), tokensIn: 100, tokensOut: 50 };
  };
}

/** `calls` (optional) collects every transport call, for assertions. */
export function createFakeLlmClient(deps: Omit<LlmClientDeps, "transport"> & { script: FakeScript; calls?: TransportCall[] }): LlmClient {
  const { script, calls, ...rest } = deps;
  return createLlmClient({ ...rest, transport: fakeTransport(script, calls) });
}
