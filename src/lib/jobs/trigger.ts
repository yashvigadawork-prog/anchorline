// HTTP side of POST /api/jobs/[name] (ARCHITECTURE 6.1, 14.2). Kept out of route.ts so tests can inject
// deps and `after`. Order: auth -> name and slot -> env guard -> claim -> 202 and background work.
import { createHash, timingSafeEqual } from "node:crypto";
import { BRAKE_VARS, loadEnv, requireTradingEnv } from "@/lib/config/env";
import { createJobDeps, type JobDeps } from "./context";
import { claimJob, executeClaimed } from "./runner";
import { JOB_NAMES, type JobName } from "./types";

export interface TriggerOptions {
  source?: Record<string, string | undefined>;
  makeDeps?: (env: ReturnType<typeof loadEnv>) => Promise<JobDeps>;
  schedule?: (work: () => Promise<unknown>) => void; // production: next/server `after`
}

const SLOT_RE = /^[a-z0-9-]{1,20}$/;
const json = (status: number, body: unknown) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const digest = (s: string) => createHash("sha256").update(s).digest();

/** Constant-time Bearer check. A missing or short CRON_SECRET rejects everything (never open). */
function authorized(req: Request, secret: string | undefined): boolean {
  if (!secret) return false;
  const m = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "");
  return m !== null && timingSafeEqual(digest(m[1]), digest(secret));
}

export async function handleJobTrigger(req: Request, name: string, o: TriggerOptions = {}): Promise<Response> {
  const source = o.source ?? process.env;
  let secret: string | undefined;
  try { secret = loadEnv(source).CRON_SECRET; } catch { secret = undefined; }
  if (!authorized(req, secret)) return json(401, { error: "unauthorized" });
  if (!(JOB_NAMES as readonly string[]).includes(name)) return json(404, { error: "unknown_job" });
  const slot = new URL(req.url).searchParams.get("slot") ?? undefined;
  if (slot !== undefined && !SLOT_RE.test(slot)) return json(400, { error: "bad_slot" });

  let env;
  try {
    // Brakes are read separately (decision B: blank brakes stop buys and AI only), so they must not stop the run here.
    env = requireTradingEnv({ ...source, ...Object.fromEntries(BRAKE_VARS.map((b) => [b, "1"])) }).env;
  } catch {
    return json(500, { error: "config_invalid" }); // names of variables are in `npm run check-env`, never in the reply
  }
  let deps: JobDeps;
  try {
    deps = await (o.makeDeps ?? ((e) => createJobDeps(e, source)))(env);
    const c = await claimJob(name as JobName, slot, deps);
    if (!c.claimed) return json(200, { duplicate: true });
    const schedule = o.schedule ?? (await import("next/server")).after;
    schedule(() => executeClaimed(c.run, deps));
    return json(202, { accepted: true, runId: c.run.runId });
  } catch {
    return json(503, { error: "unavailable" });
  }
}
