// Spec Part 12. All times are timestamptz (stored in UTC). Never store secrets here.
// Columns marked "ADDED" are not in the spec table; none of the spec columns are removed.
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const nowTs = (name: string) => ts(name).notNull().defaultNow();
const id = () => integer("id").primaryKey().generatedAlwaysAsIdentity();
const usd = (name: string) => numeric(name, { precision: 14, scale: 4, mode: "number" });
const pct = (name: string) => numeric(name, { precision: 9, scale: 4, mode: "number" });
const inList = (col: string, values: readonly string[]) =>
  sql.raw(`${col} IN (${values.map((v) => `'${v}'`).join(", ")})`);

export const TRADE_STATUSES = ["planned", "submitted", "open", "closing", "closed", "rejected", "cancelled"] as const;
export const OPEN_TRADE_STATUSES = ["planned", "submitted", "open", "closing"] as const;
export const EXIT_REASONS = [
  "time_limit", "stop_loss", "take_profit", "adverse_news", "rule_change", "cap_protection", "halt", "pilot_end",
] as const; // Part 8.4
export const CONFIRMATION_STATUSES = ["pending", "accepted", "declined", "superseded", "expired"] as const;
export const JOB_STATUSES = ["started", "succeeded", "failed", "skipped"] as const;
export const CYCLE_STAGES = ["sync", "collect", "extract", "shortlist", "plan", "ready", "quiet", "failed"] as const;
export const EXTRACT_STATUSES = ["pending", "done", "dropped", "failed"] as const;
export const SNAPSHOT_KINDS = ["open", "monitor", "postclose"] as const;
export const VERIFICATIONS = ["verified", "weakly_verified", "failed", "other_sender"] as const;

// ---------- emails and rule versions (circular reference, so typed with AnyPgColumn) ----------

export const emails = pgTable(
  "emails",
  {
    id: id(),
    direction: text("direction").notNull(),
    message_id: text("message_id").notNull(),
    in_reply_to: text("in_reply_to"),
    from_addr: text("from_addr"),
    from_domain: text("from_domain"), // ADDED: the only sender detail kept for unverified senders
    to_addr: text("to_addr"),
    subject: text("subject"),
    body: text("body"),
    received_at: nowTs("received_at"),
    sent_at: ts("sent_at"), // ADDED: outbound mail send time
    category: text("category").notNull(),
    verification: text("verification"),
    auth_results: text("auth_results"),
    action_taken: text("action_taken"),
    rule_version_id: integer("rule_version_id").references((): AnyPgColumn => rule_versions.id),
    imap_uid: integer("imap_uid"), // inbox high-water mark (ARCH 14.1)
    trading_date: date("trading_date", { mode: "string" }), // report day
    confirmation_id: integer("confirmation_id").references((): AnyPgColumn => pending_confirmations.id),
  },
  (t) => [
    uniqueIndex("emails_message_id_uq").on(t.message_id), // duplicate delivery is processed once
    index("emails_received_at_idx").on(t.received_at),
    check("emails_direction_ck", inList("direction", ["inbound", "outbound"])),
    check("emails_verification_ck", sql`${t.verification} IS NULL OR ${inList("verification", VERIFICATIONS)}`),
    // CLAUDE.md mailbox arrangement: for anyone other than the verified Karthik address
    // (inbound, failed or other_sender) keep only domain, date and a code-assigned category.
    check(
      "emails_unverified_minimal_ck",
      sql`NOT (${t.direction} = 'inbound' AND ${t.verification} IN ('failed', 'other_sender'))
        OR (${t.body} IS NULL AND ${t.from_addr} IS NULL AND ${t.to_addr} IS NULL
            AND ${t.subject} IS NULL AND ${t.in_reply_to} IS NULL AND ${t.auth_results} IS NULL)`,
    ),
    // An inbound mail with no verification result must never carry content either.
    check(
      "emails_inbound_needs_verification_ck",
      sql`${t.direction} = 'outbound' OR ${t.verification} IS NOT NULL`,
    ),
  ],
);

export const rule_versions = pgTable(
  "rule_versions",
  {
    id: id(),
    effective_from: ts("effective_from").notNull(),
    created_by: text("created_by").notNull(),
    source_email_id: integer("source_email_id").references((): AnyPgColumn => emails.id),
    params: jsonb("params").notNull(),
    custom_instructions: text("custom_instructions").array().notNull().default(sql`'{}'::text[]`),
    note: text("note"),
  },
  (t) => [
    index("rule_versions_effective_idx").on(t.effective_from),
    check("rule_versions_created_by_ck", inList("created_by", ["system", "email"])),
  ],
);

// ---------- sources and news ----------

export const sources = pgTable(
  "sources",
  {
    id: id(),
    name: text("name").notNull(),
    domain: text("domain").notNull(),
    tier: integer("tier"), // 1 to 4; null only for excluded sources
    paywalled: boolean("paywalled").notNull().default(false),
    excluded: boolean("excluded").notNull().default(false), // ADDED: Part 9.2 "Excluded" row, never used
    base_trust: doublePrecision("base_trust").notNull(),
    current_trust: doublePrecision("current_trust").notNull(),
    n_credited: integer("n_credited").notNull().default(0),
    n_wins: integer("n_wins").notNull().default(0),
  },
  (t) => [
    uniqueIndex("sources_domain_uq").on(t.domain),
    check("sources_tier_ck", sql`(${t.excluded} AND ${t.tier} IS NULL) OR (NOT ${t.excluded} AND ${t.tier} BETWEEN 1 AND 4)`),
    check("sources_trust_ck", sql`${t.base_trust} BETWEEN 0 AND 1 AND ${t.current_trust} BETWEEN 0 AND 1`),
    check("sources_counts_ck", sql`${t.n_credited} >= 0 AND ${t.n_wins} >= 0 AND ${t.n_wins} <= ${t.n_credited}`),
  ],
);

export const news_items = pgTable(
  "news_items",
  {
    id: id(),
    source_id: integer("source_id").notNull().references(() => sources.id),
    external_id: text("external_id"),
    url: text("url").notNull(),
    title: text("title").notNull(),
    publisher: text("publisher"),
    published_at: ts("published_at"),
    fetched_at: nowTs("fetched_at"),
    excerpt: text("excerpt"),
    content_hash: text("content_hash"),
    tickers: text("tickers").array().notNull().default(sql`'{}'::text[]`),
    url_status: integer("url_status"), // HTTP status of the link check (Part 9.4)
    url_checked_at: ts("url_checked_at"),
    cycle_id: integer("cycle_id").references((): AnyPgColumn => cycles.id),
    extract_status: text("extract_status").notNull().default("pending"),
    extract_reason: text("extract_reason"),
  },
  (t) => [
    uniqueIndex("news_items_source_external_uq").on(t.source_id, t.external_id), // nulls stay distinct
    index("news_items_published_idx").on(t.published_at),
    index("news_items_hash_idx").on(t.content_hash),
    check("news_items_extract_status_ck", inList("extract_status", EXTRACT_STATUSES)),
  ],
);

export const events = pgTable(
  "events",
  {
    id: id(),
    news_item_id: integer("news_item_id").notNull().references(() => news_items.id),
    ticker: text("ticker").notNull(),
    event_type: text("event_type").notNull(),
    direction: text("direction").notNull(),
    materiality: integer("materiality").notNull(),
    surprise: integer("surprise").notNull(),
    confirmed: boolean("confirmed").notNull(),
    novelty: text("novelty").notNull(),
    priced_in: text("priced_in").notNull(),
    horizon: text("horizon"), // "1", "2", "3" or "longer"
    summary: text("summary").notNull(),
    key_facts: text("key_facts").array().notNull().default(sql`'{}'::text[]`),
    confidence: doublePrecision("confidence"),
    sector: text("sector"),
    prompt_version: text("prompt_version").notNull(),
    model: text("model").notNull(),
    main_risk: text("main_risk"), // ADDED: Prompt A output field (Part 10)
    created_at: nowTs("created_at"), // ADDED
  },
  (t) => [
    index("events_news_item_idx").on(t.news_item_id),
    index("events_ticker_idx").on(t.ticker),
    check("events_direction_ck", inList("direction", ["bullish", "bearish", "neutral"])),
    check("events_materiality_ck", sql`${t.materiality} BETWEEN 1 AND 5 AND ${t.surprise} BETWEEN 1 AND 5`),
    check("events_novelty_ck", inList("novelty", ["new", "follow_up", "repeat"])),
    check("events_priced_in_ck", inList("priced_in", ["low", "medium", "high"])),
    check("events_confidence_ck", sql`${t.confidence} IS NULL OR ${t.confidence} BETWEEN 0 AND 1`),
  ],
);

export const ticker_profiles = pgTable("ticker_profiles", {
  ticker: text("ticker").primaryKey(),
  name: text("name").notNull(),
  sector: text("sector"),
  industry: text("industry"),
  cached_at: nowTs("cached_at"),
});

// ---------- job runs (Part 7.2, 7.6) ----------

export const job_runs = pgTable(
  "job_runs",
  {
    id: id(),
    job_name: text("job_name").notNull(),
    trading_date: date("trading_date", { mode: "string" }).notNull(),
    slot: text("slot").notNull().default("main"), // not null so the unique key really blocks duplicates
    status: text("status").notNull(),
    started_at: nowTs("started_at"),
    finished_at: ts("finished_at"),
    error: text("error"),
    detail: jsonb("detail"),
  },
  (t) => [
    uniqueIndex("job_runs_name_date_slot_uq").on(t.job_name, t.trading_date, t.slot),
    check("job_runs_status_ck", inList("status", JOB_STATUSES)),
  ],
);

export const llm_calls = pgTable(
  "llm_calls",
  {
    id: id(),
    run_id: integer("run_id").references(() => job_runs.id), // the job run that made the call
    stage: text("stage").notNull(),
    prompt_version: text("prompt_version"),
    prompt_name: text("prompt_name"),
    output_json: jsonb("output_json"), // parsed model output only; never inputs or keys (spec 10.2)
    model: text("model").notNull(),
    tokens_in: integer("tokens_in").notNull().default(0),
    tokens_out: integer("tokens_out").notNull().default(0),
    cost_usd: usd("cost_usd").notNull().default(0),
    latency_ms: integer("latency_ms"),
    status: text("status").notNull(),
    at: nowTs("at"),
    trace_id: text("trace_id"),
    pricing_source_date: date("pricing_source_date", { mode: "string" }),
  },
  (t) => [index("llm_calls_run_idx").on(t.run_id), index("llm_calls_at_idx").on(t.at)],
);

// ---------- cycles and trades ----------

export const cycles = pgTable(
  "cycles",
  {
    id: id(),
    trading_date: date("trading_date", { mode: "string" }).notNull(),
    round: integer("round").notNull().default(1), // 1 = the evening plan; 2 and up = in-session rounds (INTRADAY_ROUNDS)
    status: text("status").notNull(),
    notes: text("notes"),
    candidates_count: integer("candidates_count").notNull().default(0),
    entries_proposed: integer("entries_proposed").notNull().default(0),
    entries_approved: integer("entries_approved").notNull().default(0),
    quiet_reason: text("quiet_reason"),
    stage: text("stage").notNull().default("sync"), // stage ratchet, written by the decide handler (ARCH E6)
    shortlist: jsonb("shortlist"),
    decision_call_id: integer("decision_call_id").references(() => llm_calls.id),
    started_at: ts("started_at"),
    updated_at: ts("updated_at"),
  },
  (t) => [
    index("cycles_date_idx").on(t.trading_date),
    uniqueIndex("cycles_trading_date_round_uq").on(t.trading_date, t.round), // one cycle per trading date and round
    check("cycles_stage_ck", inList("stage", CYCLE_STAGES)),
  ],
);

export const trades = pgTable(
  "trades",
  {
    id: id(),
    trade_code: text("trade_code").notNull(),
    ticker: text("ticker").notNull(),
    status: text("status").notNull(),
    conviction_tier: text("conviction_tier"),
    quant_score: doublePrecision("quant_score"),
    primary_event_id: integer("primary_event_id").references(() => events.id),
    supporting_event_ids: integer("supporting_event_ids").array().notNull().default(sql`'{}'::integer[]`),
    entry_reason: text("entry_reason"),
    entry_client_order_id: text("entry_client_order_id"),
    entry_qty: integer("entry_qty"),
    entry_price: usd("entry_price"),
    entry_at: ts("entry_at"),
    stop_price: usd("stop_price"),
    exit_deadline_date: date("exit_deadline_date", { mode: "string" }),
    exit_reason_code: text("exit_reason_code"),
    exit_reason_text: text("exit_reason_text"),
    exit_price: usd("exit_price"),
    exit_at: ts("exit_at"),
    pnl_usd: usd("pnl_usd"),
    pnl_pct: pct("pnl_pct"),
    trust_used: doublePrecision("trust_used"),
    rule_version_id: integer("rule_version_id").references(() => rule_versions.id),
    risk_snapshot: jsonb("risk_snapshot"),
    decision_call_id: integer("decision_call_id").references(() => llm_calls.id),
    market_move_pct: pct("market_move_pct"),
    learned_at: ts("learned_at"), // learning done marker (ARCH 14.1)
    // ADDED columns
    cycle_id: integer("cycle_id").references(() => cycles.id),
    exit_client_order_id: text("exit_client_order_id"),
    stop_client_order_id: text("stop_client_order_id"), // the separate GTC stop (CLAUDE.md stop-order decision)
    exit_qty: integer("exit_qty"),
    created_at: nowTs("created_at"),
    updated_at: nowTs("updated_at"),
  },
  (t) => [
    uniqueIndex("trades_trade_code_uq").on(t.trade_code),
    uniqueIndex("trades_entry_client_order_uq").on(t.entry_client_order_id),
    // Part 9.3: one open trade per ticker.
    uniqueIndex("trades_one_open_per_ticker_uq")
      .on(t.ticker)
      .where(sql`${t.status} IN ('planned', 'submitted', 'open', 'closing')`),
    index("trades_status_idx").on(t.status),
    index("trades_deadline_idx").on(t.exit_deadline_date),
    check("trades_status_ck", inList("status", TRADE_STATUSES)),
    check("trades_tier_ck", sql`${t.conviction_tier} IS NULL OR ${t.conviction_tier} IN ('A', 'B', 'C')`),
    check("trades_exit_reason_ck", sql`${t.exit_reason_code} IS NULL OR ${inList("exit_reason_code", EXIT_REASONS)}`),
    check("trades_qty_ck", sql`(${t.entry_qty} IS NULL OR ${t.entry_qty} > 0) AND (${t.exit_qty} IS NULL OR ${t.exit_qty} > 0)`),
    // H2 / H6: a trade that left "planned" must name its news event and a written reason.
    check(
      "trades_event_and_reason_ck",
      sql`${t.status} IN ('planned', 'rejected', 'cancelled') OR (${t.primary_event_id} IS NOT NULL AND ${t.entry_reason} IS NOT NULL)`,
    ),
  ],
);

export const orders = pgTable(
  "orders",
  {
    id: id(),
    alpaca_order_id: text("alpaca_order_id"),
    client_order_id: text("client_order_id").notNull(),
    trade_id: integer("trade_id").references(() => trades.id),
    side: text("side").notNull(),
    qty: integer("qty").notNull(),
    type: text("type").notNull(),
    status: text("status").notNull(),
    filled_avg_price: usd("filled_avg_price"),
    submitted_at: ts("submitted_at"),
    filled_at: ts("filled_at"),
    raw: jsonb("raw"),
    // ADDED columns
    purpose: text("purpose"), // entry, exit or stop
    time_in_force: text("time_in_force"),
    stop_price: usd("stop_price"),
    filled_qty: integer("filled_qty").notNull().default(0), // partial fills
    send_attempts: integer("send_attempts").notNull().default(0), // ADDED: send tries, for the 3-try cap and the breaker
    created_at: nowTs("created_at"),
    updated_at: nowTs("updated_at"),
  },
  (t) => [
    uniqueIndex("orders_client_order_id_uq").on(t.client_order_id),
    uniqueIndex("orders_alpaca_order_id_uq").on(t.alpaca_order_id), // nulls stay distinct
    index("orders_trade_idx").on(t.trade_id),
    check("orders_side_ck", inList("side", ["buy", "sell"])),
    check("orders_qty_ck", sql`${t.qty} > 0 AND ${t.filled_qty} >= 0 AND ${t.filled_qty} <= ${t.qty}`),
    check("orders_purpose_ck", sql`${t.purpose} IS NULL OR ${inList("purpose", ["entry", "exit", "stop"])}`),
  ],
);

export const risk_events = pgTable(
  "risk_events",
  {
    id: id(), // ADDED
    cycle_id: integer("cycle_id").references(() => cycles.id),
    ticker: text("ticker"),
    rule_id: text("rule_id").notNull(),
    detail: text("detail"),
    severity: text("severity").notNull().default("medium"), // ADDED (decision, Step 3b): low, medium or high
    at: nowTs("at"),
  },
  (t) => [
    index("risk_events_cycle_idx").on(t.cycle_id),
    index("risk_events_at_idx").on(t.at),
    check("risk_events_severity_ck", inList("severity", ["low", "medium", "high"])),
  ],
);

export const portfolio_snapshots = pgTable(
  "portfolio_snapshots",
  {
    id: id(), // ADDED
    taken_at: nowTs("taken_at"),
    equity: usd("equity").notNull(),
    cash: usd("cash").notNull(),
    positions_value: usd("positions_value").notNull(),
    positions: jsonb("positions").notNull(),
    spy_price: usd("spy_price"),
    trading_date: date("trading_date", { mode: "string" }),
    kind: text("kind"),
  },
  (t) => [
    index("portfolio_snapshots_taken_idx").on(t.taken_at),
    check("portfolio_snapshots_kind_ck", sql`${t.kind} IS NULL OR ${inList("kind", SNAPSHOT_KINDS)}`),
  ],
);

// ---------- sources trust history, usage, cache ----------

export const source_trust_history = pgTable(
  "source_trust_history",
  {
    id: id(), // ADDED
    source_id: integer("source_id").notNull().references(() => sources.id),
    old: doublePrecision("old").notNull(),
    new: doublePrecision("new").notNull(),
    trade_id: integer("trade_id").references(() => trades.id),
    reason: text("reason").notNull(),
    at: nowTs("at"),
    exit_reason_code: text("exit_reason_code"), // ADDED: Part 9.5 safeguard "keep the reason"
    market_move_pct: pct("market_move_pct"), // ADDED: same
  },
  (t) => [
    index("source_trust_history_source_idx").on(t.source_id, t.at),
    // learning cannot run twice for one trade (ARCH 14.1)
    uniqueIndex("source_trust_history_source_trade_uq").on(t.source_id, t.trade_id).where(sql`${t.trade_id} IS NOT NULL`),
  ],
);

export const api_usage = pgTable(
  "api_usage",
  {
    provider: text("provider").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    calls: integer("calls").notNull().default(0),
    est_cost_usd: usd("est_cost_usd").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.provider, t.date] })],
);

export const fetch_cache = pgTable(
  "fetch_cache",
  {
    id: id(), // ADDED
    url: text("url").notNull(),
    method: text("method").notNull(),
    status: text("status").notNull(),
    reason: text("reason"),
    content_hash: text("content_hash"),
    excerpt: text("excerpt"),
    fetched_at: nowTs("fetched_at"),
  },
  (t) => [
    index("fetch_cache_url_idx").on(t.url, t.fetched_at),
    check("fetch_cache_method_ck", inList("method", ["plain", "firecrawl"])),
    check(
      "fetch_cache_status_ck",
      inList("status", ["ok", "thin", "blocked", "login_wall", "captcha", "timeout", "not_found"]),
    ),
  ],
);

// ---------- state machines and brakes (Part 7.5, 7.6) ----------

export const state_transitions = pgTable(
  "state_transitions",
  {
    id: id(),
    machine: text("machine").notNull(),
    entity_id: integer("entity_id").notNull(),
    from_state: text("from_state"), // null for the first state
    to_state: text("to_state").notNull(),
    reason: text("reason"),
    at: nowTs("at"),
  },
  (t) => [
    index("state_transitions_entity_idx").on(t.machine, t.entity_id, t.at),
    check("state_transitions_machine_ck", inList("machine", ["trade", "confirmation", "job"])),
  ],
); // append-only: a trigger in the migration blocks UPDATE and DELETE

export const brake_events = pgTable(
  "brake_events",
  {
    id: id(),
    brake: text("brake").notNull(),
    detail: jsonb("detail"),
    at: nowTs("at"),
    reset_by: text("reset_by"),
    reset_at: ts("reset_at"),
  },
  (t) => [
    index("brake_events_at_idx").on(t.at),
    check("brake_events_brake_ck", inList("brake", ["order_breaker", "spend_cap", "halt", "auditor", "other"])),
  ],
);

// ---------- families and confirmations ----------

export const families = pgTable(
  "families",
  {
    id: id(),
    label: text("label").notNull(),
    share_pct: integer("share_pct").notNull(),
    is_illustrative: boolean("is_illustrative").notNull().default(true),
  },
  (t) => [
    uniqueIndex("families_label_uq").on(t.label),
    check("families_share_ck", sql`${t.share_pct} BETWEEN 0 AND 100`),
  ],
);

export const pending_confirmations = pgTable(
  "pending_confirmations",
  {
    id: id(),
    ref_code: text("ref_code").notNull(),
    kind: text("kind").notNull(),
    tier: integer("tier").notNull(),
    patch: jsonb("patch"),
    risk_numbers: jsonb("risk_numbers"),
    status: text("status").notNull().default("pending"),
    rounds: integer("rounds").notNull().default(0),
    thread_message_ids: text("thread_message_ids").array().notNull().default(sql`'{}'::text[]`),
    created_at: nowTs("created_at"),
    last_question_at: ts("last_question_at"),
    reminder_count: integer("reminder_count").notNull().default(0),
    last_reminded_at: ts("last_reminded_at"),
    closes_at: ts("closes_at"),
    resolved_at: ts("resolved_at"),
    rule_version_id: integer("rule_version_id").references(() => rule_versions.id),
    field: text("field"), // supersede by field
    ticker: text("ticker"), // trade request
    source_email_id: integer("source_email_id").references((): AnyPgColumn => emails.id),
    used_cycle_id: integer("used_cycle_id").references(() => cycles.id), // priority watch consumed
  },
  (t) => [
    uniqueIndex("pending_confirmations_ref_uq").on(t.ref_code),
    index("pending_confirmations_status_idx").on(t.status),
    check("pending_confirmations_kind_ck", inList("kind", ["rule_change", "trade_request"])),
    check("pending_confirmations_status_ck", inList("status", CONFIRMATION_STATUSES)),
    check("pending_confirmations_tier_ck", sql`${t.tier} BETWEEN 1 AND 3`),
    check("pending_confirmations_counts_ck", sql`${t.rounds} >= 0 AND ${t.reminder_count} >= 0`),
  ],
);

export const ALL_TABLES = [
  rule_versions, sources, source_trust_history, news_items, events, ticker_profiles, cycles, trades, orders,
  risk_events, portfolio_snapshots, emails, llm_calls, api_usage, fetch_cache, state_transitions, brake_events,
  job_runs, families, pending_confirmations,
] as const;
