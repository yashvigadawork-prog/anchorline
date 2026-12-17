// Runs one job handler once: npm run job -- <name> [--date YYYY-MM-DD] [--slot <slot>]  (ARCHITECTURE 14.2, spec 7.3).
// --date runs on a fake clock at that date and the job's usual UTC time. Never prints secrets.
import { config } from "dotenv";
import { redact } from "../src/lib/config/env";
import { JOB_NAMES, type JobName } from "../src/lib/jobs/types";
import { createFakeClock } from "../src/lib/market/clock";

const USUAL_UTC: Record<JobName, string> = {
  "email-intake": "12:00", decide: "12:30", "decide-intraday": "16:30", "send-report": "13:30", execute: "14:35",
  monitor: "14:45", sweep: "20:30", "final-check": "20:52", postclose: "21:15",
};

async function main() {
  config({ path: ".env.local", quiet: true });
  const args = process.argv.slice(2);
  const flag = (f: string) => { const i = args.indexOf(f); return i < 0 ? undefined : args[i + 1]; };
  const name = args[0];
  if (!name || !(JOB_NAMES as readonly string[]).includes(name)) {
    throw new Error(`Unknown job "${name ?? ""}". Use one of: ${JOB_NAMES.join(", ")}`);
  }
  const date = flag("--date");
  if (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("--date must look like 2026-12-15");
  if (process.env.APP_ENV === "production") throw new Error("Refusing to run jobs from a laptop with APP_ENV=production.");

  // Runtime is built by backend B; loaded late (computed path) so this file compiles before it exists.
  const base = "../src/lib/jobs/";
  const { loadEnv } = await import("../src/lib/config/env");
  const { createJobDeps } = (await import(base + "context")) as typeof import("../src/lib/jobs/context");
  const { runJob } = (await import(base + "runner")) as typeof import("../src/lib/jobs/runner");
  let deps = await createJobDeps(loadEnv());
  if (date) deps = { ...deps, clock: createFakeClock(new Date(`${date}T${USUAL_UTC[name as JobName]}:00Z`)) };
  const result = await runJob(name as JobName, flag("--slot"), deps);
  console.log(`${name}: ${JSON.stringify(result)}`);
  if ("status" in result && result.status === "failed") process.exitCode = 1;
}

main().catch((e) => {
  console.error(`job failed: ${redact(e instanceof Error ? e.message : String(e))}`);
  process.exit(1);
});
