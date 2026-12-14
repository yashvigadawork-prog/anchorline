// Job dependencies and the per-run context (ARCHITECTURE 14.2). Built once per trigger; holds no secrets in logs.
import { AlpacaBroker } from "@/lib/broker/alpaca";
import { SimBroker } from "@/lib/broker/sim";
import { readBrakes, type BrakeState, type Env } from "@/lib/config/env";
import { createDb, type Db } from "@/lib/db/client";
import type { Mailer } from "@/lib/email/types";
import { createFakeLlmClient } from "@/lib/llm/fake";
import { createGeminiClient } from "@/lib/llm/gemini";
import type { BrokerAdapter } from "@/lib/broker/types";
import type { ReconcileResult } from "@/lib/broker/reconcile";
import type { LlmClient } from "@/lib/llm/types";
import { SystemClock } from "@/lib/market/clock";
import type { Clock, IsoDate } from "@/lib/market/types";
import { defaultChain } from "@/lib/news/collect";
import type { NewsSource } from "@/lib/news/types";
import type { JobName, JobResult } from "./types";
import { createGmailMailer } from "@/lib/email/gmail";
import { SimMailer } from "@/lib/email/sim-mailer";

export interface JobDeps {
  db: Db; broker: BrokerAdapter; clock: Clock; env: Env; brakes: BrakeState;
  llm: LlmClient | null; // null when brakes are not ok (decision B): no AI calls
  mailer: Mailer | null; // null until Step 9 / blank mail settings; alerts stay queued (E4)
  news: { primaries: NewsSource[]; fallbacks: NewsSource[] };
}

export interface JobRun {
  runId: number; jobName: JobName; tradingDate: IsoDate; slot: string; late: boolean;
  startedAt: Date; deadline: Date; // startedAt + STAGE_BUDGET_MS
  recon: Extract<ReconcileResult, { status: "fresh" }> | null; isTradingDay: boolean;
}

export type JobHandler = (run: JobRun, deps: JobDeps) => Promise<JobResult>;

/** SIMULATION_MODE: SimBroker, fake LLM (no scripted replies), no mailer. Otherwise the paper broker and Gemini. */
export async function createJobDeps(env: Env, source: Record<string, string | undefined> = process.env): Promise<JobDeps> {
  const db = createDb();
  const clock = new SystemClock();
  const brakes = readBrakes(source);
  const models = { fast: env.GEMINI_MODEL_FAST ?? "", smart: env.GEMINI_MODEL_SMART ?? "" };
  const base = { db, clock, models, brakes: brakes.ok ? brakes.brakes : null };
  if (env.SIMULATION_MODE) {
    const broker = new SimBroker({ clock });
    const llm = brakes.ok ? createFakeLlmClient({ ...base, script: {} }) : null;
    return { db, broker, clock, env, brakes, llm, mailer: new SimMailer(), news: { primaries: [], fallbacks: [] } };
  }
  const broker = new AlpacaBroker({ clock });
  const llm = brakes.ok && env.GEMINI_API_KEY ? createGeminiClient({ ...base, apiKey: env.GEMINI_API_KEY }) : null;
  let mailer: Mailer | null = null;
  try { mailer = createGmailMailer(env); } catch { mailer = null; } // blank mail settings: alerts stay queued (E4)
  return { db, broker, clock, env, brakes, llm, mailer, news: defaultChain({ clock, getNewsPage: broker.getNewsPage }) };
}
