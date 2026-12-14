import { handleJobTrigger } from "@/lib/jobs/trigger";

// Triggered by cron-job.org and the CLI (spec Part 7.1). POST only: no GET export, so Next answers 405.
// Replies 202 at once; the job runs after the reply (cron-job.org waits 30 s at most; Vercel Hobby allows 300 s).
export const maxDuration = 300;

export async function POST(req: Request, ctx: { params: Promise<{ name: string }> }) {
  return handleJobTrigger(req, (await ctx.params).name);
}
