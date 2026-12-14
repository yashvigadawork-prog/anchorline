// npm run evals. Sends the written test cases to the real Gemini and scores them with the spec 10.8 pass marks.
// Inputs are made-up test cases (no secrets, no real emails). Costs are recorded in llm_calls like any AI call.
import { config } from "dotenv";
import { writeFileSync } from "node:fs";
import { readBrakes, loadEnv } from "../src/lib/config/env";
import { createDb } from "../src/lib/db/client";
import { createGeminiClient } from "../src/lib/llm/gemini";
import { SystemClock } from "../src/lib/market/clock";
import { ALL_CASES } from "../tests/evals/cases";
import { runEvals, summarise } from "../tests/evals/scoring";

config({ path: ".env.local", quiet: true });
(async () => {
  const env = loadEnv(process.env);
  const brakes = readBrakes(process.env);
  if (!brakes.ok || !env.GEMINI_API_KEY) throw new Error("Brake values or the Gemini key are missing.");
  const db = createDb((process.env.DATABASE_URL ?? "").trim());
  const client = createGeminiClient({ db, clock: new SystemClock(), models: { fast: env.GEMINI_MODEL_FAST ?? "", smart: env.GEMINI_MODEL_SMART ?? "" }, brakes: brakes.brakes, apiKey: env.GEMINI_API_KEY });
  const results = await runEvals(client, ALL_CASES, `eval-${new SystemClock().now().getTime()}`);
  const sum = summarise(results);
  writeFileSync("docs/AI_EVAL_RESULTS.json", JSON.stringify({ ranAt: new SystemClock().now().toISOString(), cases: results.length, summary: sum, results }, null, 1));
  console.log(JSON.stringify({ cases: results.length, pass: sum.pass, marks: sum.marks, bySeverity: sum.bySeverity, byPrompt: sum.byPrompt, failures: sum.failures }, null, 1));
  await db.close();
})().catch((e) => { console.error("evals failed:", String(e instanceof Error ? e.message : e).slice(0, 300)); process.exitCode = 1; });
