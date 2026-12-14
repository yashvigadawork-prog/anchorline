// execute 14:35 UTC (ARCHITECTURE 14.4): halts -> exit scan -> stops -> entries. Sells before buys (spec 8.4).
import { eq } from "drizzle-orm";
import { trades } from "@/lib/db/schema";
import { transition } from "@/lib/state/transition";
import type { JobHandler } from "../context";
import { buildAllowance, buildGateContext, checkHalts, loadTradingEnv, placeMissingStops, runEntries, runExitScan, spyPrice, takeSnapshot } from "../trading";

export const executeHandler: JobHandler = async (run, deps) => {
  const { rules, calendar } = await loadTradingEnv(deps);
  const halts = await checkHalts(run, deps, rules);
  const gate = await buildGateContext(run, deps, rules, await buildAllowance(deps.db));
  const exits = await runExitScan(run, deps, rules, calendar, gate, "all");
  const stops = await placeMissingStops(run, deps, rules, calendar, gate);
  let entries = { sent: 0, cancelled: 0, refused: 0 };
  if (halts && (halts.dailyLoss || halts.drawdown)) { // a halt stops new buys: the saved plan is cancelled, not sent
    for (const t of await deps.db.select().from(trades).where(eq(trades.status, "planned"))) {
      await transition(deps.db, "trade", t.id, "cancelled", { from: "planned", reason: "halt_active", at: deps.clock.now() });
      entries.cancelled++;
    }
  } else entries = await runEntries(run, deps, rules, calendar, gate);
  await takeSnapshot(deps, run, "open", await spyPrice(deps));
  return { status: "succeeded", detail: { ...exits, stopsPlaced: stops, ...entries } };
};
