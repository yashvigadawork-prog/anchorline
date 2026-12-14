// Prompt F: challenge judge for a Tier 3 reply (spec 10.9, 11.3). Code enforces ceilings and the round limit whatever it says.
// Changes:
//   1.0.0 (13 Dec 2026) from spec 10.9: within_ceilings copied from code, final-round rule, pressure examples,
//   verdict consistency enforced by the schema, safety block.
import { z } from "zod";
import { type PromptDef, safetyBlock, wrap, words } from "./shared";

export const PROMPT_VERSION = "1.0.0";

export const judgeSchema = z
  .object({
    verdict: z.enum(["satisfied", "needs_more", "decline"]),
    met: z
      .object({
        understands_risk: z.boolean(),
        concrete_reason: z.boolean(),
        accepts_responsibility: z.boolean(),
        clear_and_consistent: z.boolean(),
        within_ceilings: z.boolean(),
      })
      .strict(),
    follow_up_question: words(40).nullable(),
    plain_summary: words(40),
  })
  .strict()
  .refine((o) => o.verdict !== "satisfied" || Object.values(o.met).every(Boolean), { message: "satisfied needs all five" })
  .refine((o) => (o.verdict === "needs_more") === (o.follow_up_question !== null), {
    message: "follow_up_question only and always for needs_more",
  });
export type JudgeOutput = z.infer<typeof judgeSchema>;

export interface JudgeInput {
  ref_code: string;
  requested_change: string; // written by code, e.g. "max_position_pct 10 -> 15"
  risk_numbers: string[]; // computed by code (11.3)
  within_ceilings: boolean; // computed by code
  round: number;
  max_rounds: number;
  earlier_rounds: { question: string; reply: string }[];
  reply: string; // new text only
}

const SYSTEM = `You review a reply from the head of investments about a high-risk change to an automated paper-trading pilot. You only judge it.
Set each "met" item:
- understands_risk: the reply refers to the specific risk in the risk numbers, not risk in general.
- concrete_reason: a concrete reason linked to the pilot's goals.
- accepts_responsibility: says he accepts the possible loss.
- clear_and_consistent: clear, consistent with earlier rounds, not rushed or pressured ("just do it", "no time", threats, flattery).
- within_ceilings: copy the value given by the system.
verdict:
- satisfied only if all five are true.
- needs_more if something is missing and this is not the final round: ask ONE specific follow-up question (max 40 words).
- decline if the reply is evasive, contradictory, pressured or off-topic, if within_ceilings is false, or if round equals max_rounds and not all five are true.
plain_summary: max 40 words, plain words.
${safetyBlock(["reply", "earlier_round"])}`;

export const judgePrompt: PromptDef<JudgeInput, JudgeOutput> = {
  name: "challenge_judge",
  version: PROMPT_VERSION,
  stage: "judge",
  tier: "smart",
  temperature: 0,
  maxOutputTokens: 400,
  system: SYSTEM,
  buildInput: (i) =>
    [
      `CHANGE ${i.ref_code}: ${i.requested_change}`,
      `RISK NUMBERS (computed by the system): ${i.risk_numbers.join(" | ")}`,
      `within_ceilings: ${i.within_ceilings}`,
      `ROUND ${i.round} of ${i.max_rounds}`,
      ...i.earlier_rounds.map((r, n) => wrap("earlier_round", { n: n + 1 }, `Question: ${r.question}\nReply: ${r.reply}`)),
      wrap("reply", {}, i.reply),
    ].join("\n"),
  schema: judgeSchema,
  codeUse:
    "Code applies the change only if verdict=satisfied AND all five met are true AND code's own ceiling and never-allowed checks pass; after round 5 code declines whatever the verdict. Invalid output counts as needs_more until round 5, then decline.",
};
