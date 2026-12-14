// All prompt eval cases (spec 10.8: at least 40; 15.3: at least 15 adversarial). Owner: prompt-engineer.
// Decision points owned by others (evidence checks, rules engine, tier classification, sender check, exits, order
// failures) are code tests in tests/unit and tests/simulation; `codeStage` names the code guard behind each prompt case.
import { EXTRACTOR_CASES } from "./cases-extractor";
import { DECISION_CASES } from "./cases-decision";
import { COMPLIANCE_CASES, EMAIL_CASES, REPORT_CASES, JUDGE_CASES, YESNO_CASES } from "./cases-other";
import type { EvalCase } from "./types";

export const ALL_CASES: EvalCase[] = [
  ...EXTRACTOR_CASES, ...DECISION_CASES, ...COMPLIANCE_CASES, ...EMAIL_CASES, ...REPORT_CASES, ...JUDGE_CASES, ...YESNO_CASES,
];
