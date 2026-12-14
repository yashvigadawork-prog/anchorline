// final-check 20:52 UTC: sweep again, then alert on anything still past its deadline (an H3 breach).
import { inArray } from "drizzle-orm";
import { trades } from "@/lib/db/schema";
import { queueAlert } from "../alerts";
import type { JobHandler } from "../context";
import { buildAllowance, buildGateContext, loadTradingEnv, runExitScan } from "../trading";

export const finalCheckHandler: JobHandler = async (run, deps) => {
  const { rules, calendar } = await loadTradingEnv(deps);
  const gate = await buildGateContext(run, deps, rules, await buildAllowance(deps.db));
  const sum = await runExitScan(run, deps, rules, calendar, gate, "deadline_only");
  const left = (await deps.db.select().from(trades).where(inArray(trades.status, ["open", "closing"])))
    .filter((t) => t.exit_deadline_date !== null && t.exit_deadline_date <= run.tradingDate);
  if (left.length > 0) {
    await queueAlert(deps.db, { key: "deadline-open", subject: "Positions still open at their deadline", at: deps.clock.now(), text: `${left.map((t) => t.ticker).join(", ")} still open after the final check.` });
  }
  return { status: "succeeded", detail: { ...sum, stillOpen: left.length } };
};
