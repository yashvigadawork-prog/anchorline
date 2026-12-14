// Opt-in: runs the state functions against the real Neon test database (RUN_NEON_TESTS=1, APP_ENV=local).
import { config } from "dotenv";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createDb } from "@/lib/db/client";
import { job_runs, trades } from "@/lib/db/schema";
import { claimJobRun, finishJobRun } from "@/lib/state/jobs";
import { createWithState, transition } from "@/lib/state/transition";
import { InvalidTransitionError } from "@/lib/safety/errors";

describe.skipIf(process.env.RUN_NEON_TESTS !== "1")("state machines on Neon", () => {
  it("claims once, moves, refuses illegal, and cleans its own rows", async () => {
    config({ path: ".env.local", quiet: true });
    const db = createDb();
    const at = new Date();
    const k = { jobName: "neon_selftest", tradingDate: "2000-01-03", slot: String(Date.now()), at };
    try {
      const a = await claimJobRun(db, k);
      expect(a.claimed).toBe(true);
      expect((await claimJobRun(db, k)).claimed).toBe(false);
      if (a.claimed) {
        await finishJobRun(db, a.runId, "succeeded", { reason: "selftest", at });
        await db.delete(job_runs).where(eq(job_runs.id, a.runId));
      }
      const id = await createWithState(db, "trade", { trade_code: `NEON${Date.now()}`, ticker: "ZZZZ" } as never, "planned", "selftest", at);
      try {
        await transition(db, "trade", id, "cancelled", { from: "planned", reason: "selftest", at });
        await expect(transition(db, "trade", id, "open", { from: "cancelled" as never, reason: "x", at })).rejects.toBeInstanceOf(InvalidTransitionError);
      } finally {
        await db.delete(trades).where(eq(trades.id, id));
      }
    } finally {
      await db.close();
    }
  }, 60_000);
});
