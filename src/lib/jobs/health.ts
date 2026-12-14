import { desc } from "drizzle-orm";
import { AlpacaBroker } from "@/lib/broker/alpaca";
import { createReadonlyDb, schema } from "@/lib/db/client";
import { SystemClock } from "@/lib/market/clock";

// Spec Part 13.1. Public: only fixed words and job names. Error text, hosts and addresses never leave this file.

export type Check = "ok" | "error" | "not_configured";
export type JobHealth = { name: string; lastStatus: string; lastRunAt: string | null };
export type Health = {
  status: "ok" | "degraded";
  appEnv: string;
  time: string;
  database: Check;
  broker: Check;
  jobs: JobHealth[];
};
export type HealthDeps = {
  env: Record<string, string | undefined>;
  now: () => Date;
  readJobs: () => Promise<JobHealth[]>;
  pingBroker: () => Promise<void>;
};

const BROKER_TIMEOUT_MS = 4000;
const blank = (v: string | undefined) => (v ?? "").trim() === "";

/** Latest run of each job. Reads only job_runs.job_name/status/started_at/finished_at (never `error`). */
async function readJobsFromDb(): Promise<JobHealth[]> {
  const t = schema.job_runs;
  const rows = await createReadonlyDb()
    .selectDistinctOn([t.job_name], { name: t.job_name, status: t.status, startedAt: t.started_at, finishedAt: t.finished_at })
    .from(t)
    .orderBy(t.job_name, desc(t.started_at));
  return rows.map((r) => ({ name: r.name, lastStatus: r.status, lastRunAt: (r.finishedAt ?? r.startedAt)?.toISOString() ?? null }));
}

/** A cheap read (the market clock). Never places an order. */
async function pingAlpaca(): Promise<void> {
  const broker = new AlpacaBroker({ clock: new SystemClock(), timeoutMs: BROKER_TIMEOUT_MS });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error("timeout")), BROKER_TIMEOUT_MS); });
  try { await Promise.race([broker.getClock(), limit]); } finally { clearTimeout(timer); }
}

export const defaultHealthDeps = (): HealthDeps => ({
  env: process.env,
  now: () => new SystemClock().now(),
  readJobs: readJobsFromDb,
  pingBroker: pingAlpaca,
});

export async function getHealth(deps: HealthDeps = defaultHealthDeps()): Promise<Health> {
  const { env } = deps;
  let database: Check = "not_configured";
  let jobs: JobHealth[] = [];
  if (!blank(env.DATABASE_URL_READONLY)) {
    try { jobs = await deps.readJobs(); database = "ok"; } catch { database = "error"; }
  }
  let broker: Check = "not_configured";
  const brokerSet = env.SIMULATION_MODE?.trim() !== "true" && !blank(env.ALPACA_KEY_ID) && !blank(env.ALPACA_SECRET_KEY);
  if (brokerSet) {
    try { await deps.pingBroker(); broker = "ok"; } catch { broker = "error"; }
  }
  const status = database === "error" || broker === "error" ? "degraded" : "ok";
  return { status, appEnv: env.APP_ENV?.trim() || "local", time: deps.now().toISOString(), database, broker, jobs };
}
