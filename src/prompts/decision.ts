// Prompt B: decision maker, once per cycle (spec 10.4). The AI picks events and a tier only; code sizes and approves.
// Changes:
//   1.0.0 (13 Dec 2026) from spec 10.4: written tier rubric, long-only rule for bearish events, one exit review per
//   open position, priced-in and earnings flags passed in as data, safety block, schema refinements.
import { z } from "zod";
import { type PromptDef, safetyBlock, wrap, words, TICKER, ID } from "./shared";

export const PROMPT_VERSION = "1.0.0";

export const decisionSchema = z
  .object({
    entries: z
      .array(
        z
          .object({
            event_id: ID,
            ticker: TICKER,
            conviction_tier: z.enum(["A", "B", "C"]),
            thesis: words(60),
            why_not_priced_in: words(30),
            expected_move_pct: z.tuple([z.number().min(-50).max(50), z.number().min(-50).max(50)]),
            exit_plan: words(25),
            main_risks: z.array(words(20)).min(1).max(3),
          })
          .strict()
          .refine((e) => e.expected_move_pct[0] <= e.expected_move_pct[1], { message: "low must be <= high" }),
      )
      .max(10),
    exits: z.array(z.object({ ticker: TICKER, action: z.enum(["hold", "exit"]), reason: words(30) }).strict()),
    notable_skips: z.array(z.object({ event_id: ID, reason: words(30) }).strict()).max(5),
    day_summary: words(60),
  })
  .strict()
  .refine((o) => new Set(o.entries.map((e) => e.ticker)).size === o.entries.length, { message: "one entry per ticker" });
export type DecisionOutput = z.infer<typeof decisionSchema>;

export interface DecisionCandidate {
  event_id: string;
  ticker: string;
  company: string;
  event_type: string;
  direction: string;
  confirmed: boolean;
  novelty: string;
  source_tier: number;
  source_trust: number;
  quant_score: number;
  move_since_news_pct: number | null;
  flags: string[]; // e.g. priced_in_unknown, earnings_unknown, earnings_in_window
  summary: string;
  key_facts: string[];
}
export interface DecisionPosition {
  ticker: string;
  days_held: number;
  deadline: string;
  pnl_pct: number;
  entry_summary: string;
  new_info: string[]; // summaries of new events on this ticker since entry
}
export interface DecisionInput {
  rules: { max_hold_trading_days: number; min_conviction_tier: string | null; blocked_tickers: string[]; blocked_sectors: string[]; new_entries_paused: boolean };
  custom_instructions: string[];
  pace: { completed: number; open: number; target: number; sessions_left: number };
  positions: DecisionPosition[];
  candidates: DecisionCandidate[];
}

const SYSTEM = `You are the lead analyst of a small, rule-bound, long-only US stock paper-trading pilot. You propose; a separate rules engine sizes every trade and decides what is allowed.

Tasks:
1. From the <candidate> items, choose the few best new entries, if any. Each entry rests on ONE candidate: copy its event_id and its ticker exactly.
2. For EVERY <position>, give one exit review: hold or exit, with the reason.

How to choose:
- Quality over quantity. A trade without a good reason is worse than no trade. If nothing is good enough, return no entries and say why in day_summary. Pace is a soft goal, never a reason to take a weak trade.
- Long-only: only bullish events can be entries. Never enter on a bearish or neutral event.
- Avoid: unconfirmed events, repeats, stale news, a large move already made since the news (move_since_news_pct), earnings inside the hold window, conflicting candidates on the same ticker, blocked tickers or sectors, and anything the custom instructions forbid. If new entries are paused, return no entries.
- Tier rubric: A = confirmed, new, material and surprising, from a trusted source, with no warning flags. B = good but with one weakness. C = acceptable but weaker. Never A when a flag is present.
- Exit a position when new information breaks its thesis or is clearly bad news; otherwise hold. The deadline is enforced by code.
- notable_skips: up to 5 strong-looking candidates you rejected, with the reason.
- Reasons must make sense to an investment committee member reading them a week later: name the event, the fact and the reason. Numbers only as written in the data. Positions are held at most max_hold_trading_days (ACTIVE RULES).
${safetyBlock(["candidate", "position", "custom_instructions"])}`;

export const decisionPrompt: PromptDef<DecisionInput, DecisionOutput> = {
  name: "decision_maker",
  version: PROMPT_VERSION,
  stage: "decide",
  tier: "smart",
  temperature: 0.2,
  maxOutputTokens: 2000,
  system: SYSTEM,
  buildInput: (i) =>
    [
      `ACTIVE RULES: ${JSON.stringify(i.rules)}`,
      wrap("custom_instructions", {}, i.custom_instructions.length ? i.custom_instructions.map((s) => `- ${s}`).join("\n") : "(none)"),
      `PACE: ${i.pace.completed} completed, ${i.pace.open} open, target ${i.pace.target}, ${i.pace.sessions_left} sessions left`,
      "OPEN POSITIONS:",
      ...(i.positions.length
        ? i.positions.map((p) =>
            wrap("position", { ticker: p.ticker, days_held: p.days_held, deadline: p.deadline, pnl_pct: p.pnl_pct },
              `Entry reason: ${p.entry_summary}\nNew information: ${p.new_info.length ? p.new_info.join(" | ") : "none"}`),
          )
        : ["(none)"]),
      "CANDIDATES:",
      ...(i.candidates.length
        ? i.candidates.map((c) =>
            wrap("candidate", {
              event_id: c.event_id, ticker: c.ticker, company: c.company, event_type: c.event_type, direction: c.direction,
              confirmed: c.confirmed, novelty: c.novelty, source_tier: c.source_tier, source_trust: c.source_trust,
              quant_score: c.quant_score, move_since_news_pct: c.move_since_news_pct, flags: c.flags.join(","),
            }, `${c.summary}\n${c.key_facts.map((f) => `- ${f}`).join("\n")}`),
          )
        : ["(none)"]),
    ].join("\n"),
  schema: decisionSchema,
  codeUse:
    "Code drops any entry whose event_id is not a candidate or whose ticker differs from that candidate's, applies tier caps for flags, inserts the URLs, runs compliance (Prompt C) and the 13 risk checks; exits for unknown tickers are ignored. Invalid output means no new entries; exits still run by rule.",
};

