// Gemini price table (spec Part 14: one config file, source and date recorded).
// Standard paid-tier list prices, USD per 1M tokens; output includes thinking tokens.
// Source: https://ai.google.dev/gemini-api/docs/pricing, read 13 Dec 2026 (docs/VERIFIED_FACTS.md).
// The shared key is assumed unpaid (free of charge), so these are ESTIMATES (decision D11) at the paid price.

export const PRICING_SOURCE_DATE = "2026-12-13";

export const PRICES_PER_MTOK: Readonly<Record<string, { input: number; output: number }>> = {
  "gemini-3.5-flash-lite": { input: 0.3, output: 2.5 },
  "gemini-4-hydrogen": { input: 1.5, output: 7.5 },
};

/** Cost in USD, or null when the model is not in the table (the client then refuses the call). */
export function costUsd(model: string, tokensIn: number, tokensOut: number): number | null {
  const p = PRICES_PER_MTOK[model];
  return p ? (tokensIn * p.input + tokensOut * p.output) / 1_000_000 : null;
}

/** Deliberately high token estimate before a call: about 3 characters per token (English averages about 4). */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 3);
