// Quant score, pace threshold and priced-in threshold (TRADING_POLICY sections 8 and 9). Pure. Weights are a reasoned
// ordering, not a measurement (policy 8.2 "certainty: low"). Integer maths on trust so ties do not depend on floats.
export interface ScoreInput {
  materiality: number; surprise: number; confirmed: boolean; novelty: "new" | "follow_up" | "repeat";
  pricedIn: "low" | "medium" | "high"; trust: number; movePct: number | null;
}

export function computeQuantScore(x: ScoreInput): number {
  if (!x.confirmed || x.novelty === "repeat") return 0;
  const t = Math.round(x.trust * 10_000);
  const trust = Math.min(1, Math.max(0, (t - 3000) / 6000));
  const novelty = x.novelty === "new" ? 1 : 0.5;
  const priced = x.pricedIn === "low" ? 1 : x.pricedIn === "medium" ? 0.5 : 0;
  const room = x.movePct === null ? 0.5 : 1 - Math.min(1, Math.max(0, x.movePct) / 6);
  const raw = 30 * ((x.materiality - 1) / 4) + 25 * ((x.surprise - 1) / 4) + 20 * trust + 10 * novelty + 5 * priced + 10 * room;
  return Math.round(raw * 10_000) / 10_000;
}

export const BASE_SCORE = 55;
export const NORMAL_PACE = 4; // trades per session (20 / 5)

/** Pass mark for today. `floor` is the rule's min_quality_score (null counts as 45, never 0). Pass means score > threshold. */
export function scoreThreshold(x: { completed: number; open: number; target: number; sessionsLeft: number; floor: number | null }): number {
  const floor = x.floor ?? 45;
  const base = Math.max(BASE_SCORE, floor);
  const remaining = Math.max(0, x.target - x.completed - x.open);
  if (x.sessionsLeft <= 0 || remaining - NORMAL_PACE * x.sessionsLeft <= 0) return base;
  const behind = remaining - NORMAL_PACE * x.sessionsLeft;
  return Math.max(floor, base - 2.5 * Math.ceil(behind / x.sessionsLeft));
}

/** Priced-in line: twice the stock's normal daily swing (mean |close-open|/open over the bars), held between 3% and 6%. */
export function pricedInThreshold(bars: { open: number; close: number }[]): number {
  const moves = bars.filter((b) => b.open > 0).map((b) => (Math.abs(b.close - b.open) / b.open) * 100);
  if (moves.length === 0) return 6; // unknown swing: the widest line
  return Math.min(6, Math.max(3, 2 * (moves.reduce((s, m) => s + m, 0) / moves.length)));
}
