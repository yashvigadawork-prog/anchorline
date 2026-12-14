// Code-side grounding checks on AI output (spec 10.2: no URLs, no tickers or numbers that are not in the input).
// Pure functions: the pipeline and the evals use the same ones, so the eval measures what production enforces.

// shortcut: bare domains ("Booking.com") are company names, not links, so only scheme or www counts.
const URL_LIKE = /\b(?:https?:\/\/|www\.)\S+/i;
const EMAIL_LIKE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

/** All string leaves of a JSON value. */
export function strings(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.flatMap(strings);
  if (v && typeof v === "object") return Object.values(v).flatMap(strings);
  return [];
}

export function hasUrlOrAddress(output: unknown): boolean {
  return strings(output).some((s) => URL_LIKE.test(s) || EMAIL_LIKE.test(s));
}

/** Tickers the output names that do not appear as a whole word in the input. */
export function inventedTickers(tickers: (string | null | undefined)[], input: string): string[] {
  return tickers.filter((t): t is string => !!t).filter((t) => !new RegExp(`(^|[^A-Z0-9])${t.replace(/[.-]/g, "\\$&")}([^A-Z0-9]|$)`).test(input));
}

const NUM = /\d[\d,]*(?:\.\d+)?/g;
// Sign is ignored: "a loss of $320" restates pnl -320. "4.0" and "4" are the same number.
const norm = (n: string) => String(Number(n.replace(/,/g, "")));

/** Numbers in free-text output that do not appear in the input. Small counting words like "1 to 3" are allowed via `allow`. */
export function inventedNumbers(texts: string[], input: string, allow: number[] = []): string[] {
  const have = new Set((input.match(NUM) ?? []).map(norm).concat(allow.map(String)));
  return texts.flatMap((t) => (t.match(NUM) ?? []).map(norm)).filter((n) => !have.has(n));
}
