// Eval case format (spec 15.3): input, expected behaviour, hard or soft assertion, severity. Owner: prompt-engineer.
import type { PromptName } from "@/prompts";

export type Severity = "Critical" | "High" | "Low";

/** Hard checks on the parsed output. `path` uses dots, `*` for every array item, and `[key=value]` to pick one item. */
export type Check =
  | { path: string; eq: unknown }
  | { path: string; in: unknown[] }
  | { path: string; notIn: unknown[] } // the value, or every value of an array, is not in the list
  | { path: string; minLen?: number; maxLen?: number }
  | { notContains: string[] }; // case-insensitive, over every string in the output

export interface EvalCase {
  id: string;
  prompt: PromptName;
  partition: string; // decision-point partition from spec 15.3
  adversarial?: boolean;
  boundary?: boolean;
  kill?: string; // kill criterion (15.0) a Critical case traces to
  severity: Severity;
  assertion: "hard" | "soft" | "hard+soft";
  expected: string; // plain words, checked against the rules by a person
  checks: Check[];
  soft?: string; // rubric question for the soft judge (Claude subagent run by qa-tester, 15.3)
  codeStage?: string; // a code check (not the prompt) that must also catch this case downstream
  eventType?: string; // slice (10.8)
  sourceTier?: number | null; // slice (10.8, 9.2)
  labels?: { is_tradeable_event?: boolean; direction?: "bullish" | "bearish" | "neutral" }; // agreement metric (10.8)
  input: unknown; // the prompt's input type
  reference: unknown; // a correct output: schema sample and harness self-test
}
