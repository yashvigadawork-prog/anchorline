// Prompt loader: returns a prompt (text + schema) by name and version (spec 10.2). Unknown name or version throws,
// so a stored prompt_version can never silently resolve to different text.
import type { PromptDef } from "./shared";
import { extractorPrompt } from "./extractor";
import { decisionPrompt } from "./decision";
import { compliancePrompt } from "./compliance";
import { emailPrompt } from "./email-analyzer";
import { reportPrompt } from "./report";
import { judgePrompt } from "./challenge-judge";
import { yesNoPrompt } from "./yes-no";

export const PROMPTS = {
  event_extractor: extractorPrompt,
  decision_maker: decisionPrompt,
  compliance_reviewer: compliancePrompt,
  email_analyzer: emailPrompt,
  report_narrative: reportPrompt,
  challenge_judge: judgePrompt,
  yes_no_reader: yesNoPrompt,
} as const;
export type PromptName = keyof typeof PROMPTS;

export function getPrompt<N extends PromptName>(name: N, version?: string): (typeof PROMPTS)[N] {
  const p = PROMPTS[name];
  if (!p) throw new Error(`unknown prompt: ${String(name)}`);
  // Only the current version is in code; older texts live in git history (each file's change notes).
  if (version !== undefined && version !== p.version) throw new Error(`prompt ${name} version ${version} not available (current ${p.version})`);
  return p;
}

export type { PromptDef };
export { maskSensitive, wrap } from "./shared";
export { hasUrlOrAddress, inventedTickers, inventedNumbers } from "./checks";
