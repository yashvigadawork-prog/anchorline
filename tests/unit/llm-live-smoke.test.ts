// Live smoke: one real Gemini call per model, neutral text only (shared key on unpaid terms, spec 6.3).
// Skipped unless LLM_LIVE=1. Run: LLM_LIVE=1 npx vitest run tests/unit/llm-live-smoke.test.ts
import { config } from "dotenv";
import { afterAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import * as s from "@/lib/db/schema";
import { SystemClock } from "@/lib/market/clock";
import { createGeminiClient } from "@/lib/llm/gemini";
import { freshDb } from "./_db-test-utils";

config({ path: ".env.local", quiet: true });
vi.setConfig({ testTimeout: 120_000, hookTimeout: 30_000 });
const live = process.env.LLM_LIVE === "1";

describe.skipIf(!live)("Gemini live smoke", () => {
  const closers: (() => Promise<void>)[] = [];
  afterAll(() => Promise.all(closers.map((c) => c())));

  for (const tier of ["fast", "smart"] as const) {
    it(`${tier} model returns schema-valid JSON and logs one row`, async () => {
      const { db, client } = await freshDb();
      closers.push(() => client.close());
      const llm = createGeminiClient({
        db, clock: new SystemClock(), apiKey: process.env.GEMINI_API_KEY ?? "",
        models: { fast: process.env.GEMINI_MODEL_FAST ?? "", smart: process.env.GEMINI_MODEL_SMART ?? "" },
        brakes: { aiDailyBudgetUsd: 0.05, aiTotalBudgetUsd: 0.05, maxLlmCallsPerRun: 3, maxOrdersPerDay: 100 },
      });
      const r = await llm.generateJson({
        stage: "extract", promptName: "smoke", promptVersion: "0", tier, runId: "smoke", maxOutputTokens: 512,
        system: "Return JSON only, matching the schema. Use only the provided text.",
        input: "<text>The garden has three red tulips and two yellow roses.</text> How many flowers in total, and which colours appear?",
        schema: z.object({ total: z.number().int(), colours: z.array(z.string()) }),
      });
      const rows = await db.select().from(s.llm_calls);
      // Safe to print: model, status, token counts, cost. No key, no text.
      console.log(rows.map((x) => ({ model: x.model, status: x.status, in: x.tokens_in, out: x.tokens_out, cost: x.cost_usd, ms: x.latency_ms })));
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.data.total).toBe(5);
      expect(rows.at(-1)?.status).toBe("ok");
    });
  }
});
