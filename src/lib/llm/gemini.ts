// Gemini transport over plain fetch (generateContent REST, https://ai.google.dev/api/generate-content,
// read 13 Dec 2026; model names live-checked in docs/VERIFIED_FACTS.md fact 50).
// Thinking tokens count inside maxOutputTokens and are billed as output, so maxOutputTokens bounds the cost.
// No `tools` field is ever sent: the AI gets no tools, and Grounding with Google Search stays OFF.
// The key travels only in the x-goog-api-key header; it is never logged or put in an error.
import { AppError, errorFromHttpStatus,ResponseShapeError, TimeoutError, UpstreamServerError } from "@/lib/safety/errors";
import { createLlmClient, type LlmClientDeps, type Transport } from "./client";
import type { LlmClient } from "./types";

const BASE = "https://generativelanguage.googleapis.com/v1beta";

type GeminiReply = {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
};

const THINKING_HEADROOM_TOKENS = 6000;

export function geminiTransport(apiKey: string, fetchFn: typeof fetch = fetch): Transport {
  return async (c) => {
    const body = {
      systemInstruction: { parts: [{ text: c.system }] },
      contents: [{ role: "user", parts: [{ text: c.input }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseJsonSchema: c.jsonSchema,
        temperature: 0.1, // spec 10.2: 0 to 0.2
        maxOutputTokens: c.maxOutputTokens + THINKING_HEADROOM_TOKENS, // the limit counts thinking tokens too; answers stay short by prompt and schema
        thinkingConfig: { thinkingLevel: "low" }, // thinking tokens count against maxOutputTokens; "high" left the JSON empty (eval run 14 Dec)
      },
    };
    let json: GeminiReply;
    try {
      const res = await fetchFn(`${BASE}/models/${encodeURIComponent(c.model)}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(c.timeoutMs),
      });
      if (!res.ok) {
        const wait = Number(res.headers.get("retry-after"));
        throw errorFromHttpStatus("gemini", res.status, { safeDetail: { model: c.model }, retryAfterMs: wait > 0 ? wait * 1000 : undefined });
      }
      json = (await res.json()) as GeminiReply;
    } catch (err) {
      if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
        throw new TimeoutError("gemini", "Gemini call timed out", { code: "GEMINI_TIMEOUT", safeDetail: { model: c.model } });
      }
      if (err instanceof SyntaxError) throw new ResponseShapeError("gemini", "Gemini reply was not JSON", { code: "GEMINI_BAD_BODY" });
      if (err instanceof AppError) throw err; // the HTTP status error from above
      throw new UpstreamServerError("gemini", "Gemini network error", { code: "GEMINI_NETWORK", safeDetail: { model: c.model } });
    }
    const parts = json.candidates?.[0]?.content?.parts ?? [];
    const u = json.usageMetadata ?? {};
    return {
      text: parts.filter((p) => !p.thought).map((p) => p.text ?? "").join(""), // empty (blocked, cut off) goes to the repair path
      tokensIn: u.promptTokenCount ?? 0,
      tokensOut: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0), // thinking is billed as output
    };
  };
}

export function createGeminiClient(deps: Omit<LlmClientDeps, "transport"> & { apiKey: string }): LlmClient {
  const { apiKey, ...rest } = deps;
  return createLlmClient({ ...rest, transport: geminiTransport(apiKey) });
}
