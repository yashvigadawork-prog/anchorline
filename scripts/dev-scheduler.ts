// Local stand-in for cron-job.org (spec 7.2, 7.3): triggers jobs at their UTC times while the laptop is on.
//   npm run dev:scheduler                                  real clock, Ctrl+C to stop
//   npm run dev:scheduler -- --fake 2026-12-14 --days 5    simulated week on a fake clock, runs at once
// Refuses if APP_ENV=production. Stop it before go-live (spec Part 16 step 9). Never prints secrets.
import { config } from "dotenv";
import { loadEnv, redact } from "../src/lib/config/env";
import { DECIDE_STAGES, MONITOR_SLOTS, type JobName } from "../src/lib/jobs/types";
import { createFakeClock, SystemClock } from "../src/lib/market/clock";

const hhmm = (d: Date) => d.toISOString().slice(11, 16);
const mm = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const monitorTimes = MONITOR_SLOTS.map((s) => `${s.slice(0, 2)}:${s.slice(2)}`);
// decide runs one stage per trigger: one trigger per stage, 2 min apart, from 12:30.
const decideTimes = DECIDE_STAGES.map((_, i) => hhmm(new Date(Date.UTC(2000, 0, 1, 12, 30 + 2 * i))));

/** Jobs due at this UTC minute. Weekdays only, except email-intake (every 5 min, all week). */
export function dueAt(now: Date): JobName[] {
  const t = hhmm(now);
  const weekday = now.getUTCDay() >= 1 && now.getUTCDay() <= 5;
  const due: JobName[] = [];
  if (mm(t) % 5 === 0) due.push("email-intake");
  if (!weekday) return due;
  if (decideTimes.includes(t)) due.push("decide");
  if (t === "13:30") due.push("send-report");
  if (t === "14:35") due.push("execute");
  if (monitorTimes.includes(t)) due.push("monitor");
  if (t === "20:30") due.push("sweep");
  if (t === "20:52") due.push("final-check");
  if (t === "21:15") due.push("postclose");
  return due;
}

async function main() {
  config({ path: ".env.local", quiet: true });
  const args = process.argv.slice(2);
  const flag = (f: string) => { const i = args.indexOf(f); return i < 0 ? undefined : args[i + 1]; };
  if (process.env.APP_ENV === "production") throw new Error("Refusing to start: APP_ENV=production. The local scheduler is for localhost only.");
  const fakeStart = flag("--fake");
  if (fakeStart !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(fakeStart)) throw new Error("--fake must look like 2026-12-14");
  const days = Number(flag("--days") ?? 5);
  if (!Number.isInteger(days) || days < 1 || days > 14) throw new Error("--days must be 1 to 14");

  // Runtime is built by backend B; loaded late (computed path) so this file compiles before it exists.
  const base = "../src/lib/jobs/";
  const { createJobDeps } = (await import(base + "context")) as typeof import("../src/lib/jobs/context");
  const { runJob } = (await import(base + "runner")) as typeof import("../src/lib/jobs/runner");
  let deps = await createJobDeps(loadEnv());
  const fake = fakeStart ? createFakeClock(new Date(`${fakeStart}T00:00:00Z`)) : null;
  if (fake) {
    if (!deps.env.SIMULATION_MODE) throw new Error("--fake needs SIMULATION_MODE=true so no real service is called.");
    deps = { ...deps, clock: fake };
  }

  const fire = async (at: Date) => {
    for (const name of dueAt(at)) {
      // one failed job (e.g. a database blip) must not stop the schedule
      const r = await runJob(name, undefined, deps).catch((e) => ({ status: "error", error: redact(e instanceof Error ? e.message : String(e)).slice(0, 200) }));
      console.log(`${at.toISOString().slice(0, 16)}Z ${name}: ${JSON.stringify(r)}`);
    }
  };

  if (fake) {
    const end = fake.now().getTime() + days * 86_400_000;
    while (fake.now().getTime() < end) {
      await fire(fake.now());
      fake.advance(60_000);
    }
    console.log("Simulated period finished.");
    return;
  }
  console.log("Local scheduler running (UTC times from spec 7.2). Ctrl+C to stop.");
  let last = Math.floor(new SystemClock().now().getTime() / 60_000) - 1; // minutes already handled; a missed minute (laptop asleep) is caught up by monitor, not replayed
  for (;;) {
    const cur = Math.floor(new SystemClock().now().getTime() / 60_000);
    if (cur > last) { last = cur; await fire(new Date(cur * 60_000)); }
    await new Promise((r) => setTimeout(r, 5_000));
  }
}

main().catch((e) => {
  console.error(`dev-scheduler failed: ${redact(e instanceof Error ? e.message : String(e))}`);
  process.exit(1);
});
