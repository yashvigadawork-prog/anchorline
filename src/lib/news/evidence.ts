// Evidence map (spec Part 9.6): code decides whether a candidate is checked enough. The AI's own confidence is
// never the test. Questions run in the table's order; a failed short-circuit row ends the check at once, and the
// stopping question is returned so the candidate can be saved with it (9.6, last bullet).
import type { LinkCheck } from "./links";
import { namesMatch } from "./text";
import { IGNORE_BELOW, PRIMARY_MIN_TRUST } from "./trust";

export type EvidenceQuestion =
  | "event" | "company_match" | "link" | "fresh" | "tradeable" | "priced_in" | "earnings" | "source_trust" | "rules";
export type EvidenceFlag = "priced_in_unknown" | "earnings_unknown" | "link_from_supporting_source";

export interface EvidenceInput {
  /** Prompt A output fields (after schema validation). Missing = null. */
  event: { isTradeableEvent: boolean | null; isConfirmed: boolean | null; primaryTicker: string | null };
  /** Company name in the article (from the extractor) and the asset name for the ticker (Alpaca asset data). */
  names: { articleCompany: string | null; assetName: string | null };
  /** Link checks: the primary source's link, then any supporting links already checked. */
  links: { primary: LinkCheck | null; supporting: readonly LinkCheck[] };
  fresh: { publishedAt: Date; previousClose: Date; overlapMs: number; alreadyTradedEvent: boolean };
  /** From the risk engine (price and volume floors, tradable, not halted). null = not checked = not passed. */
  tradeable: boolean | null;
  /** Move since the news (%) and the analyst's threshold. null move = unknown. */
  pricedIn: { movePct: number | null; thresholdPct: number };
  earnings: { nextEarningsDate: string | null };
  primaryTrust: number;
  /** Rules engine and compliance reviewer verdict. null = not checked = blocked. */
  rulesAllow: boolean | null;
}

export interface EvidenceResult {
  sufficient: boolean;
  stoppedAt?: EvidenceQuestion;
  reason?: string;
  flags: EvidenceFlag[];
  /** "B" when earnings are unknown (starting rule; never tier A when priced-in is unknown). */
  maxTier: "A" | "B";
  usedLink?: LinkCheck;
  /** Best known publish time (an SEC page's "Accepted" time beats the date-only feed time). */
  publishedAt: Date;
}

export function assessEvidence(x: EvidenceInput): EvidenceResult {
  const flags: EvidenceFlag[] = [];
  let maxTier: "A" | "B" = "A";
  let publishedAt = x.fresh.publishedAt;
  const stop = (q: EvidenceQuestion, reason: string): EvidenceResult => ({ sufficient: false, stoppedAt: q, reason, flags, maxTier, publishedAt });

  // 1. Specific, confirmed event at a named company.
  if (x.event.isTradeableEvent !== true || x.event.isConfirmed !== true || !x.event.primaryTicker) {
    return stop("event", "not a specific, confirmed event with a named ticker");
  }
  // 2. The company is the one the ticker stands for (a name collision ends the check).
  if (!x.names.articleCompany || !x.names.assetName || !namesMatch(x.names.articleCompany, x.names.assetName)) {
    return stop("company_match", "company in the article does not match the ticker's company");
  }
  // 3. The link opens and supports the event; else a supporting source's link.
  let usedLink: LinkCheck | undefined = x.links.primary?.ok ? x.links.primary : undefined;
  if (!usedLink) {
    usedLink = x.links.supporting.find((l) => l.ok);
    if (!usedLink) return stop("link", `no link opens and names the company (${x.links.primary?.reason ?? "not checked"})`);
    flags.push("link_from_supporting_source");
  }
  // 4. Fresh and new.
  const accepted = [x.links.primary, ...x.links.supporting].find((l) => l?.acceptedAt)?.acceptedAt;
  if (accepted && accepted > publishedAt) publishedAt = accepted;
  if (publishedAt.getTime() <= x.fresh.previousClose.getTime() - x.fresh.overlapMs) return stop("fresh", "published before the previous close");
  if (x.fresh.alreadyTradedEvent) return stop("fresh", "this event was already traded");
  // 5. Tradeable and liquid.
  if (x.tradeable !== true) return stop("tradeable", "below the price or volume floors, not tradable, halted, or not checked");
  // 6. Priced in. No short-circuit: the other questions still run, but a move past the threshold fails at the end.
  let pricedIn = false;
  if (x.pricedIn.movePct === null) { flags.push("priced_in_unknown"); maxTier = "B"; }
  else pricedIn = Math.abs(x.pricedIn.movePct) >= x.pricedIn.thresholdPct;
  // 7. Earnings inside the hold window (no short-circuit).
  if (!x.earnings.nextEarningsDate) { flags.push("earnings_unknown"); maxTier = "B"; }
  // 8. Source trust.
  if (x.primaryTrust < IGNORE_BELOW) return stop("source_trust", "source trust below 0.15: ignored");
  if (x.primaryTrust < PRIMARY_MIN_TRUST) return stop("source_trust", "source trust below 0.30: supporting only, no other primary");
  // 9. Karthik's rules.
  if (x.rulesAllow !== true) return stop("rules", "blocked by the rules engine or the compliance reviewer");
  if (pricedIn) return stop("priced_in", "the price already moved past the threshold since the news");
  return { sufficient: true, flags, maxTier, usedLink, publishedAt };
}
