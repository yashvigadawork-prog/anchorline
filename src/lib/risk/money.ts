// Exact comparisons (policy: never round a percentage before comparing). Money in whole cents, percentages in
// hundredths of a point; every limit is tested by cross-multiplying integers.
export const cents = (usd: number): number => Math.round(usd * 100);
export const bp = (pct: number): number => Math.round(pct * 100);
/** value / equity >= pct / 100, exactly (all inputs in cents or hundredths). */
export const atLeast = (valueC: number, equityC: number, pct: number): boolean => valueC * 10_000 >= bp(pct) * equityC;
export const atMost = (valueC: number, equityC: number, pct: number): boolean => valueC * 10_000 <= bp(pct) * equityC;
export const MAX_FUTURE_SKEW_MS = 5_000; // data stamped later than this ahead of now is not trusted (QA-L4)
export const MAX_DATA_AGE_MS = 120_000; // spec 8.4a: 120 s passes, 121 s fails
