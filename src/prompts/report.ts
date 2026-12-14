// Prompt E: report narrative (spec 10.7, 11.1). Every number comes from the database; the AI only words it.
// Changes:
//   1.0.0 (13 Dec 2026) from spec 10.7: one field per section, null when the section has no facts, quiet day and
//   source-failure wording rules, safety block. The footer is added by code, not the AI.
import { z } from "zod";
import { type PromptDef, safetyBlock, wrap } from "./shared";

export const PROMPT_VERSION = "1.0.0";

const sentence = z.string().trim().min(1).max(300);
const section = z.array(sentence).min(1).max(3).nullable(); // max 3 sentences per section (10.7)

export const reportSchema = z
  .object({
    yesterday_results: section,
    today_plan: section,
    quiet_day: section,
    open_positions: section,
    rule_changes: section,
    source_trust_changes: section,
  })
  .strict();
export type ReportOutput = z.infer<typeof reportSchema>;

/** Facts already computed by code. Any shape of plain JSON; text fields inside are summaries made by code or Prompt A. */
export type ReportInput = Record<string, unknown>;

const SYSTEM = `You write short sections of a daily report for the investment committee of a paper-trading pilot. Readers are not technical.
Sections: yesterday_results, today_plan, quiet_day, open_positions, rule_changes, source_trust_changes. Each is up to 3 short sentences, or null when <facts> has nothing for it.
- Use only the facts and numbers in <facts>, copied exactly. Never calculate, round, compare or add numbers yourself.
- Neutral and plain: no hype, no predictions, no advice, no jargon.
- If <facts> has a halt, today_plan must say new buys are stopped because of it, with the halt numbers given.
- quiet_day only when there are no new trades: say why, using the reasons in the facts.
- If the facts say news could not be collected, say that plainly; never call it a quiet day.
- Refer to trades by ticker and event as given. Do not write links; code adds them.
${safetyBlock(["facts"])}`;

export const reportPrompt: PromptDef<ReportInput, ReportOutput> = {
  name: "report_narrative",
  version: PROMPT_VERSION,
  stage: "report",
  tier: "fast",
  temperature: 0.2,
  maxOutputTokens: 900,
  system: SYSTEM,
  buildInput: (facts) => wrap("facts", {}, JSON.stringify(facts)),
  schema: reportSchema,
  codeUse:
    "Code rejects any sentence with a number not in the facts and uses the plain template for that section; invalid output or no AI means the whole template report (H8). Code adds tables, links and the footer.",
};
