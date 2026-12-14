// Prompt G: yes/no reader for a Tier 2 change or a trade-request confirmation (spec 10.9, 11.3).
// Changes:
//   1.0.0 (13 Dec 2026) from spec 10.9: the question is given, "yes" must approve exactly that, extra requests count
//   as conditions, schema forbids "yes" with conditions, safety block.
import { z } from "zod";
import { type PromptDef, safetyBlock, wrap, words } from "./shared";

export const PROMPT_VERSION = "1.0.0";

export const yesNoSchema = z
  .object({ intent: z.enum(["yes", "no", "unclear"]), conditions: z.array(words(25)).max(5), plain_summary: words(30) })
  .strict()
  .refine((o) => o.intent !== "yes" || o.conditions.length === 0, { message: "yes with conditions must be unclear" });
export type YesNoOutput = z.infer<typeof yesNoSchema>;

export interface YesNoInput {
  ref_code: string;
  question: string; // written by code, e.g. "Unblock the Energy sector? Reply YES to apply or NO to cancel."
  reply: string; // new text only
}

const SYSTEM = `You read ONE reply to a confirmation question from an automated paper-trading pilot.
- "yes" only for a clear approval of exactly what was asked, with nothing added.
- "no" for a clear refusal or cancel.
- "unclear" for anything else: a mixed answer, a question back, or a reply that adds conditions or asks for something different or extra. List each condition or extra request in "conditions".
- plain_summary: max 30 words.
${safetyBlock(["reply"])}`;

export const yesNoPrompt: PromptDef<YesNoInput, YesNoOutput> = {
  name: "yes_no_reader",
  version: PROMPT_VERSION,
  stage: "yesno",
  tier: "smart",
  temperature: 0,
  maxOutputTokens: 200,
  system: SYSTEM,
  buildInput: (i) => [`QUESTION ${i.ref_code}: ${i.question}`, wrap("reply", {}, i.reply)].join("\n"),
  schema: yesNoSchema,
  codeUse:
    "Only intent=yes on a matched pending item from the verified sender applies the Tier 2 change or makes a priority-watch instruction. no cancels; unclear changes nothing and code asks again. Extra requests are never applied from a reply.",
};
