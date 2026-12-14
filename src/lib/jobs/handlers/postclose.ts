// postclose 21:15 UTC (no orders): settle closed trades, learn from them, evening snapshot, audit, pilot wrap-up.
import { auditRules, tripOnFindings } from "@/lib/safety/auditor";
import { learnFromClosedTrades } from "@/lib/learning/trust";
import { sendWrapUp } from "@/lib/reports/daily";
import { queueAlert } from "../alerts";
import type { JobHandler } from "../context";
import { settleClosedTrades } from "../settle";
import { loadTradingEnv, spyPrice, takeSnapshot } from "../trading";

export const postcloseHandler: JobHandler = async (run, deps) => {
  const { rules } = await loadTradingEnv(deps);
  const settled = await settleClosedTrades(deps.db, deps.broker, deps.clock.now());
  const learned = await learnFromClosedTrades(deps.db, deps.clock.now());
  await takeSnapshot(deps, run, "postclose", await spyPrice(deps));
  const findings = await auditRules(deps.db, run.recon, rules, deps.clock.now());
  if (await tripOnFindings(deps.db, findings, deps.clock.now())) {
    await queueAlert(deps.db, { key: "auditor", subject: "Rule auditor stopped new buying", text: findings.map((f) => `${f.rule}: ${f.detail}`).join("\n"), at: deps.clock.now() });
  }
  if (run.tradingDate === deps.env.PILOT_END_DATE) await sendWrapUp(deps, deps.clock.now());
  return { status: "succeeded", detail: { settled, learned: learned.length, findings: findings.length } };
};
