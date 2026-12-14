// ai-engineer. LlmClient core through the FakeLlmClient (spec 7.5 item 3, 7.7 Gemini row, 10.2; ARCHITECTURE 3.5).
import { afterAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { PGlite } from "@electric-sql/pglite";
import * as s from "@/lib/db/schema";
import type { Brakes } from "@/lib/config/env";
import { createFakeClock } from "@/lib/market/clock";
import { createFakeLlmClient, type FakeScript } from "@/lib/llm/fake";
import { toGeminiSchema, type TransportCall } from "@/lib/llm/client";
import { geminiTransport } from "@/lib/llm/gemini";
import { PRICING_SOURCE_DATE } from "@/lib/llm/pricing";
import type { LlmRequest } from "@/lib/llm/types";
import { RateLimitedError, RefusedError } from "@/lib/safety/errors";
import { freshDb } from "./_db-test-utils";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const clients: PGlite[] = [];
afterAll(() => Promise.all(clients.map((c) => c.close())));

const BRAKES: Brakes = { aiDailyBudgetUsd: 1, aiTotalBudgetUsd: 5, maxLlmCallsPerRun: 50, maxOrdersPerDay: 100 };
const MODELS = { fast: "gemini-3.5-flash-lite", smart: "gemini-4-hydrogen" };
const Out = z.object({ total: z.number().int() });
const req = (o: Partial<LlmRequest<{ total: number }>> = {}): LlmRequest<{ total: number }> => ({
  stage: "extract", promptName: "extractor", promptVersion: "1.0", tier: "fast", system: "sys",
  input: "<news_item>neutral</news_item>", schema: Out, runId: "cycle-1", maxOutputTokens: 500, ...o,
});

async function setup(script: FakeScript, brakes: Brakes | null = BRAKES, models = MODELS) {
  const { db, client } = await freshDb();
  clients.push(client);
  const clock = createFakeClock(new Date("2026-12-14T12:30:00Z"));
  const calls: TransportCall[] = [];
  const llm = createFakeLlmClient({ db, clock, brakes, models, script, calls, random: () => 0 });
  const rows = () => db.select().from(s.llm_calls).orderBy(s.llm_calls.id);
  return { db, clock, calls, llm, rows };
}

describe("LlmClient core", () => {
  it("success: one ok row with tokens, cost, prompt name@version, pricing date", async () => {
    const t = await setup({ queue: [{ json: { total: 5 }, tokensIn: 1000, tokensOut: 200 }] });
    const r = await t.llm.generateJson(req());
    expect(r).toMatchObject({ ok: true, data: { total: 5 }, model: MODELS.fast });
    const [row] = await t.rows();
    expect(row).toMatchObject({ status: "ok", stage: "extract", prompt_version: "extractor@1.0", model: MODELS.fast, tokens_in: 1000, tokens_out: 200, pricing_source_date: PRICING_SOURCE_DATE });
    expect(row.cost_usd).toBeCloseTo(0.0008, 4); // 1000 x 0.30/1M + 200 x 2.50/1M
    expect(r.ok && r.callId).toBe(String(row.id));
    expect(row).toMatchObject({ prompt_name: "extractor", output_json: { total: 5 } }); // parsed output and name saved (spec 10.2)
    expect(t.calls[0].jsonSchema).toMatchObject({ type: "object" });
  });

  it("429 twice then ok: retried with growing waits on the same model", async () => {
    const t = await setup({ queue: [{ fail: "429" }, { fail: "429" }, { json: { total: 1 } }] });
    const start = t.clock.now().getTime();
    expect((await t.llm.generateJson(req())).ok).toBe(true);
    expect((await t.rows()).map((r) => r.status)).toEqual(["rate_limited", "rate_limited", "ok"]);
    expect(t.calls.every((c) => c.model === MODELS.fast)).toBe(true);
    expect(t.clock.now().getTime() - start).toBe(1_000 + 2_000);
  });

  it("5xx four times: falls back to the other model", async () => {
    const t = await setup({ queue: [{ fail: "5xx" }, { fail: "5xx" }, { fail: "5xx" }, { fail: "5xx" }, { json: { total: 2 } }] });
    const r = await t.llm.generateJson(req());
    expect(r).toMatchObject({ ok: true, model: MODELS.smart });
    expect((await t.rows()).map((x) => x.status)).toEqual(["server_error", "server_error", "server_error", "server_error", "ok"]);
  });

  it("smart tier falls back to fast", async () => {
    const t = await setup({ queue: [{ fail: "timeout" }, { fail: "timeout" }, { fail: "timeout" }, { fail: "timeout" }, { json: { total: 2 } }] });
    expect(await t.llm.generateJson(req({ tier: "smart" }))).toMatchObject({ ok: true, model: MODELS.fast });
  });

  it("permanent 400 is not retried: straight to the fallback model", async () => {
    const t = await setup({ queue: [{ fail: "400" }, { json: { total: 3 } }] });
    expect(await t.llm.generateJson(req())).toMatchObject({ ok: true, model: MODELS.smart });
    expect((await t.rows()).map((x) => x.status)).toEqual(["refused", "ok"]);
  });

  it("still 429 after both models: queued, 8 rows", async () => {
    const t = await setup({ queue: Array.from({ length: 8 }, () => ({ fail: "429" as const })) });
    expect(await t.llm.generateJson(req())).toEqual({ ok: false, reason: "queued" });
    expect(await t.rows()).toHaveLength(8);
  });

  it("still 5xx after both models: unavailable", async () => {
    const t = await setup({ queue: Array.from({ length: 8 }, () => ({ fail: "5xx" as const })) });
    expect(await t.llm.generateJson(req())).toEqual({ ok: false, reason: "unavailable" });
  });

  it("timeout is charged at its worst case (it may have been billed)", async () => {
    const t = await setup({ queue: [{ fail: "timeout" }, { json: { total: 1 } }] });
    await t.llm.generateJson(req());
    const [row] = await t.rows();
    expect(row.status).toBe("timeout");
    expect(row.cost_usd).toBeGreaterThan(0.001); // 500 output tokens x 2.50/1M plus input
  });

  it("invalid JSON then repair succeeds: the repair call carries the bad reply and the errors", async () => {
    const t = await setup({ queue: [{ text: "{total: five" }, { json: { total: 5 } }] });
    const r = await t.llm.generateJson(req());
    expect(r).toMatchObject({ ok: true, data: { total: 5 } });
    expect((await t.rows()).map((x) => x.status)).toEqual(["invalid_output", "ok"]);
    expect(t.calls[1].input).toContain("<previous_output>\n{total: five");
    expect(t.calls[1].input).toContain("not valid JSON");
    expect(r.ok && r.costUsd).toBeGreaterThan(0);
  });

  it("wrong shape then repair still wrong: invalid_output, item dropped, exactly one repair", async () => {
    const t = await setup({ queue: [{ json: { total: "five" } }, { json: { count: 5 } }, { json: { total: 5 } }] });
    const r = await t.llm.generateJson(req());
    expect(r).toMatchObject({ ok: false, reason: "invalid_output" });
    expect(t.calls).toHaveLength(2);
    expect(t.calls[1].input).toContain("<validation_errors>");
  });

  it("blank brake (null): refused as budget, no call sent, refusal row written", async () => {
    const t = await setup({ queue: [{ json: { total: 1 } }] }, null);
    expect(await t.llm.generateJson(req())).toEqual({ ok: false, reason: "budget" });
    expect(t.calls).toHaveLength(0);
    expect((await t.rows()).map((x) => x.status)).toEqual(["refused_budget"]);
  });

  it("model missing from the price table: refused as budget", async () => {
    const t = await setup({ byStage: { extract: { total: 1 } } }, BRAKES, { fast: "gemini-unknown", smart: "gemini-unknown-2" });
    expect(await t.llm.generateJson(req())).toEqual({ ok: false, reason: "budget" });
    expect(t.calls).toHaveLength(0);
  });

  it("MAX_LLM_CALLS_PER_RUN: counts attempts per run; another run has its own count", async () => {
    const t = await setup({ queue: [{ fail: "5xx" }], byStage: { extract: { total: 1 } } }, { ...BRAKES, maxLlmCallsPerRun: 3 });
    expect((await t.llm.generateJson(req())).ok).toBe(true); // 2 attempts
    expect((await t.llm.generateJson(req())).ok).toBe(true); // 3rd attempt
    expect(await t.llm.generateJson(req())).toEqual({ ok: false, reason: "call_cap" });
    expect((await t.llm.generateJson(req({ runId: "cycle-2" }))).ok).toBe(true);
    expect(t.calls).toHaveLength(4);
    expect((await t.rows()).filter((x) => x.status === "refused_call_cap")).toHaveLength(1);
  });

  it("daily cap: refuses a call whose worst case would cross AI_DAILY_BUDGET_USD; yesterday's spend does not count", async () => {
    const t = await setup({ byStage: { extract: { total: 1 } } }, { ...BRAKES, aiDailyBudgetUsd: 0.01 });
    await t.db.insert(s.llm_calls).values({ stage: "extract", model: MODELS.fast, status: "ok", cost_usd: 0.5, at: new Date("2026-12-13T20:00:00Z") });
    await t.db.insert(s.llm_calls).values({ stage: "extract", model: MODELS.fast, status: "ok", cost_usd: 0.0085, at: new Date("2026-12-14T01:00:00Z") });
    // worst case of req(): ~15 input tokens + 500 output = ~0.00125; 0.0085 + 0.00125 <= 0.01
    expect((await t.llm.generateJson(req())).ok).toBe(true);
    // A bigger output budget would cross it: 0.0085 + 0.0002 + 1000 x 2.5/1M > 0.01
    expect(await t.llm.generateJson(req({ maxOutputTokens: 1000 }))).toEqual({ ok: false, reason: "budget" });
    expect(t.calls).toHaveLength(1);
  });

  it("total cap: refuses a call that could cross AI_TOTAL_BUDGET_USD", async () => {
    const t = await setup({ byStage: { extract: { total: 1 } } }, { ...BRAKES, aiTotalBudgetUsd: 0.6 });
    await t.db.insert(s.llm_calls).values({ stage: "decide", model: MODELS.smart, status: "ok", cost_usd: 0.5995, at: new Date("2026-12-10T13:00:00Z") });
    expect(await t.llm.generateJson(req())).toEqual({ ok: false, reason: "budget" });
    expect(t.calls).toHaveLength(0);
  });

  it("cap reached in the middle of retries stops at once (no more calls)", async () => {
    // Each timeout is charged ~0.00125; the cap allows the first two only.
    const t = await setup({ queue: Array.from({ length: 8 }, () => ({ fail: "timeout" as const })) }, { ...BRAKES, aiDailyBudgetUsd: 0.003 });
    expect(await t.llm.generateJson(req())).toEqual({ ok: false, reason: "budget" });
    expect(t.calls).toHaveLength(2);
  });

  it("byStage replies can depend on the input (fake for simulation)", async () => {
    const t = await setup({ byStage: { extract: (c: TransportCall) => ({ total: c.input.length }) } });
    expect(await t.llm.generateJson(req({ input: "abc" }))).toMatchObject({ ok: true, data: { total: 3 } });
  });
});

describe("Gemini transport (mocked fetch, no network)", () => {
  const call: TransportCall = { stage: "extract", model: "gemini-3.5-flash-lite", system: "S", input: "I", jsonSchema: { type: "object" }, maxOutputTokens: 300, timeoutMs: 1_000 };

  it("sends JSON mode with the schema, no tools (grounding off); key only in the header; thinking billed as output", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: "thinking...", thought: true }, { text: '{"total":5}' }] } }],
        usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 10, thoughtsTokenCount: 25 },
      }), { status: 200 }));
    const r = await geminiTransport("test-key-not-real", fetchFn)(call);
    expect(r).toEqual({ text: '{"total":5}', tokensIn: 40, tokensOut: 35 });
    const [url, init] = fetchFn.mock.calls[0];
    expect(String(url)).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent");
    expect(String(url)).not.toContain("test-key");
    expect((init?.headers as Record<string, string>)["x-goog-api-key"]).toBe("test-key-not-real");
    const body = JSON.parse(String(init?.body));
    expect(body.tools).toBeUndefined();
    expect(body.generationConfig).toMatchObject({ responseMimeType: "application/json", responseJsonSchema: { type: "object" }, maxOutputTokens: 6300, thinkingConfig: { thinkingLevel: "low" } });
    expect(body.generationConfig.temperature).toBeLessThanOrEqual(0.2);
  });

  it("maps 429 to RateLimitedError and 400 to RefusedError, without the key in the message", async () => {
    for (const [status, cls] of [[429, RateLimitedError], [400, RefusedError]] as const) {
      const fetchFn = async () => new Response("{}", { status });
      const err = await geminiTransport("test-key-not-real", fetchFn as unknown as typeof fetch)(call).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(cls);
      expect(String((err as Error).message)).not.toContain("test-key");
    }
  });

  it("toGeminiSchema drops $schema", () => {
    const js = toGeminiSchema(Out);
    expect(js.$schema).toBeUndefined();
    expect(js).toMatchObject({ type: "object", properties: { total: { type: "integer" } } });
  });
});
