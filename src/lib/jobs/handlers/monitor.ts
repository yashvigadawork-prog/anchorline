// monitor every 15 min during US hours (ARCHITECTURE 14.4): halts -> exit scan -> stops -> snapshot -> auditor -> catch-ups.
import { heldNewsCheck } from "@/lib/pipeline/held-news";
import { auditRules, tripOnFindings } from "@/lib/safety/auditor";
import { queueAlert } from "../alerts";
import { dueCatchups } from "../catchup";
import type { JobHandler } from "../context";
import { buildAllowance, buildGateContext, checkHalts, loadTradingEnv, placeMissingStops, runEntries, runExitScan, spyPrice, takeSnapshot } from "../trading";

export const monitorHandler: JobHandler = async (run, deps) => {
  const { rules, calendar } = await loadTradingEnv(deps);
  await checkHalts(run, deps, rules);
  const held = await heldNewsCheck(run, deps); // before the exit scan, so adverse news can trigger a sale in the same run
  const gate = await buildGateContext(run, deps, rules, await buildAllowance(deps.db));
  const exits = await runExitScan(run, deps, rules, calendar, gate, "all");
  if (run.recon) await runEntries(run, deps, rules, calendar, gate); // retries buys that were only waiting for fresh data (planned trades older than open + 2 h are cancelled inside)
  const stops = await placeMissingStops(run, deps, rules, calendar, gate);
  await takeSnapshot(deps, run, "monitor", await spyPrice(deps));
  const findings = await auditRules(deps.db, run.recon, rules, deps.clock.now());
  if (await tripOnFindings(deps.db, findings, deps.clock.now())) {
    await queueAlert(deps.db, { key: "auditor", subject: "Rule auditor stopped new buying", text: findings.map((f) => `${f.rule}: ${f.detail}`).join("\n"), at: deps.clock.now() });
  }
  const { runJob } = await import("../runner"); // late import: runner imports the handlers
  for (const c of await dueCatchups(deps.db, deps.clock.now(), calendar)) if (c.job !== "monitor") await runJob(c.job, c.slot, deps);
  return { status: "succeeded", detail: { ...exits, stopsPlaced: stops, findings: findings.length, heldNewsChecked: held.checked } };
};
