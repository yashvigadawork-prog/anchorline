// sweep 20:30 UTC: sell every position that reached its deadline (spec 8.4, H3).
import type { JobHandler } from "../context";
import { buildAllowance, buildGateContext, loadTradingEnv, runExitScan } from "../trading";

export const sweepHandler: JobHandler = async (run, deps) => {
  const { rules, calendar } = await loadTradingEnv(deps);
  const gate = await buildGateContext(run, deps, rules, await buildAllowance(deps.db));
  return { status: "succeeded", detail: { ...(await runExitScan(run, deps, rules, calendar, gate, "deadline_only")) } };
};
