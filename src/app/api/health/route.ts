import { connection } from "next/server";
import { SystemClock } from "@/lib/market/clock";
import { getHealth } from "@/lib/jobs/health";

// Public health check (spec Part 13.1). No auth, no secrets. The answer is reused for 30 seconds, so a flood of requests
// cannot flood Alpaca with real-key calls (security review S-M4).
let cached: { at: number; body: unknown } | null = null;
const TTL_MS = 30_000;

export async function GET() {
  await connection();
  const now = new SystemClock().now().getTime();
  if (!cached || now - cached.at > TTL_MS) cached = { at: now, body: await getHealth() };
  return Response.json(cached.body, { headers: { "cache-control": "no-store" } });
}
