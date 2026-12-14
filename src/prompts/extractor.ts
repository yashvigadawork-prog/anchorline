// Prompt A: event extractor, one news item per call (spec 10.3, 9.6 row 1).
// Changes:
//   1.0.0 (13 Dec 2026) from spec 10.3: definitions for each decision field, ticker must be copied from the item,
//   name-collision rule, shared safety block, links and addresses masked before the call, schema refinements.
import { z } from "zod";
import { type PromptDef, safetyBlock, wrap, words, TICKER, ID, SECTORS } from "./shared";

export const PROMPT_VERSION = "1.0.0";

export const EVENT_TYPES = [
  "earnings_results", "guidance_change", "mna_announced", "mna_rumor", "regulatory_decision", "clinical_result",
  "major_contract", "product_launch", "analyst_rating_change", "management_change", "capital_raise_or_buyback",
  "dividend_change", "litigation_or_investigation", "operations_disruption", "index_change", "macro_or_sector", "other",
] as const;

export const extractorSchema = z
  .object({
    item_id: ID,
    is_tradeable_event: z.boolean(),
    event_type: z.enum(EVENT_TYPES),
    primary_ticker: TICKER.nullable(),
    company_name: z.string().max(80).nullable(),
    other_tickers: z.array(TICKER).max(10),
    sector: z.enum(SECTORS).nullable(),
    direction: z.enum(["bullish", "bearish", "neutral"]),
    materiality: z.number().int().min(1).max(5),
    surprise: z.number().int().min(1).max(5),
    is_confirmed: z.boolean(),
    novelty: z.enum(["new", "follow_up", "repeat"]),
    likely_priced_in: z.enum(["low", "medium", "high"]),
    expected_horizon_days: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal("longer")]),
    summary: words(25),
    key_facts: z.array(words(20)).max(3),
    main_risk: words(20),
    confidence: z.number().min(0).max(1),
    not_tradeable_reason: words(15).nullable(),
  })
  .strict()
  .refine((o) => o.is_tradeable_event || o.not_tradeable_reason !== null, {
    message: "not_tradeable_reason is required when is_tradeable_event is false",
  });
export type ExtractorOutput = z.infer<typeof extractorSchema>;

export interface ExtractorInput {
  id: string;
  published: string; // ISO time from the source
  publisher: string;
  symbols: string[]; // tickers the feed attached, if any
  title: string;
  text: string; // cleaned body, capped at about 2,000 tokens by code (9.7)
}

const SYSTEM = `You classify ONE news item for a short-term (1 to 3 trading day), long-only US stock paper-trading pilot. A rules engine, not you, decides what is traded.

Fill the JSON fields from the <news_item> only:
- is_tradeable_event: true only for a specific, discrete event at one named company that has happened or was officially announced (results, guidance, deal, approval, trial result, contract, launch, rating change, management change, buyback or offering, dividend, lawsuit, outage, index change). False for opinion or commentary, previews, general market or macro news, lists, and items with no clear company. When false, give not_tradeable_reason (max 15 words); otherwise null.
- is_confirmed: false for rumors, "sources say", "people familiar", unconfirmed reports, speculation, or a report the company denies. If the item says the company denies or rejects a report, the underlying report is NOT confirmed: set false.
- primary_ticker: the main company's ticker, copied exactly as written in the item text or the symbols attribute. If no ticker for that company is written, null. If a symbol in the attribute belongs to a different company than the one the text is about, do not use it. other_tickers: other tickers written in the item.
- direction: likely effect on the primary company's stock over 1 to 3 days. neutral if mixed or unclear.
- materiality 1-5: 1 trivial, 3 notable for this company, 5 changes its value a lot (for example a takeover offer or a pivotal trial result).
- surprise 1-5 from the text only: 1 fully expected, 5 a shock ("beat estimates", "unexpected" raise it).
- novelty: new = first report; follow_up = new detail on a known event; repeat = restates older news.
- other_tickers: only tickers of other companies the article itself discusses; never copy a symbol from the symbols attribute that belongs to a different company than the article.
- likely_priced_in: high if the text says the stock already moved 5% or more on this news (a 10% jump is high); medium if it mentions some move; otherwise low.
- event_type: the closest type; macro_or_sector for economy-wide or sector-wide news.
- summary max 25 words; key_facts max 3, each max 20 words, numbers copied exactly from the text; main_risk max 20 words. Plain and factual, no hype. A reader a week later must understand it without the article.
- confidence 0 to 1: how clearly the text supports your answers.
${safetyBlock(["news_item"])}`;

export const extractorPrompt: PromptDef<ExtractorInput, ExtractorOutput> = {
  name: "event_extractor",
  version: PROMPT_VERSION,
  stage: "extract",
  tier: "fast",
  temperature: 0,
  maxOutputTokens: 500,
  system: SYSTEM,
  buildInput: (i) =>
    wrap("news_item", { id: i.id, published: i.published, publisher: i.publisher, symbols: i.symbols.join(",") }, `${i.title}\n${i.text}`),
  schema: extractorSchema,
  codeUse:
    "Code keeps the event only if is_tradeable_event and is_confirmed are true, primary_ticker is in the item's text or symbols and names the asset (9.6); freshness, links, trust and liquidity are code checks. Otherwise the item is dropped with the reason.",
};
