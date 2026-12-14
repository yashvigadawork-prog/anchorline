CREATE TABLE "api_usage" (
	"provider" text NOT NULL,
	"date" date NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"est_cost_usd" numeric(14, 4) DEFAULT 0 NOT NULL,
	CONSTRAINT "api_usage_provider_date_pk" PRIMARY KEY("provider","date")
);
--> statement-breakpoint
CREATE TABLE "brake_events" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "brake_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"brake" text NOT NULL,
	"detail" jsonb,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"reset_by" text,
	"reset_at" timestamp with time zone,
	CONSTRAINT "brake_events_brake_ck" CHECK (brake IN ('order_breaker', 'spend_cap', 'halt', 'auditor', 'other'))
);
--> statement-breakpoint
CREATE TABLE "cycles" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cycles_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"trading_date" date NOT NULL,
	"status" text NOT NULL,
	"notes" text,
	"candidates_count" integer DEFAULT 0 NOT NULL,
	"entries_proposed" integer DEFAULT 0 NOT NULL,
	"entries_approved" integer DEFAULT 0 NOT NULL,
	"quiet_reason" text
);
--> statement-breakpoint
CREATE TABLE "emails" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "emails_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"direction" text NOT NULL,
	"message_id" text NOT NULL,
	"in_reply_to" text,
	"from_addr" text,
	"from_domain" text,
	"to_addr" text,
	"subject" text,
	"body" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"category" text NOT NULL,
	"verification" text,
	"auth_results" text,
	"action_taken" text,
	"rule_version_id" integer,
	CONSTRAINT "emails_direction_ck" CHECK (direction IN ('inbound', 'outbound')),
	CONSTRAINT "emails_verification_ck" CHECK ("emails"."verification" IS NULL OR verification IN ('verified', 'weakly_verified', 'failed', 'other_sender')),
	CONSTRAINT "emails_unverified_minimal_ck" CHECK (NOT ("emails"."direction" = 'inbound' AND "emails"."verification" IN ('failed', 'other_sender'))
        OR ("emails"."body" IS NULL AND "emails"."from_addr" IS NULL AND "emails"."to_addr" IS NULL
            AND "emails"."subject" IS NULL AND "emails"."in_reply_to" IS NULL AND "emails"."auth_results" IS NULL)),
	CONSTRAINT "emails_inbound_needs_verification_ck" CHECK ("emails"."direction" = 'outbound' OR "emails"."verification" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"news_item_id" integer NOT NULL,
	"ticker" text NOT NULL,
	"event_type" text NOT NULL,
	"direction" text NOT NULL,
	"materiality" integer NOT NULL,
	"surprise" integer NOT NULL,
	"confirmed" boolean NOT NULL,
	"novelty" text NOT NULL,
	"priced_in" text NOT NULL,
	"horizon" text,
	"summary" text NOT NULL,
	"key_facts" text[] DEFAULT '{}'::text[] NOT NULL,
	"confidence" double precision,
	"sector" text,
	"prompt_version" text NOT NULL,
	"model" text NOT NULL,
	"main_risk" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "events_direction_ck" CHECK (direction IN ('bullish', 'bearish', 'neutral')),
	CONSTRAINT "events_materiality_ck" CHECK ("events"."materiality" BETWEEN 1 AND 5 AND "events"."surprise" BETWEEN 1 AND 5),
	CONSTRAINT "events_novelty_ck" CHECK (novelty IN ('new', 'follow_up', 'repeat')),
	CONSTRAINT "events_priced_in_ck" CHECK (priced_in IN ('low', 'medium', 'high')),
	CONSTRAINT "events_confidence_ck" CHECK ("events"."confidence" IS NULL OR "events"."confidence" BETWEEN 0 AND 1)
);
--> statement-breakpoint
CREATE TABLE "families" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "families_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"label" text NOT NULL,
	"share_pct" integer NOT NULL,
	"is_illustrative" boolean DEFAULT true NOT NULL,
	CONSTRAINT "families_share_ck" CHECK ("families"."share_pct" BETWEEN 0 AND 100)
);
--> statement-breakpoint
CREATE TABLE "fetch_cache" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "fetch_cache_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"url" text NOT NULL,
	"method" text NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"content_hash" text,
	"excerpt" text,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fetch_cache_method_ck" CHECK (method IN ('plain', 'firecrawl')),
	CONSTRAINT "fetch_cache_status_ck" CHECK (status IN ('ok', 'thin', 'blocked', 'login_wall', 'captcha', 'timeout', 'not_found'))
);
--> statement-breakpoint
CREATE TABLE "job_runs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "job_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"job_name" text NOT NULL,
	"trading_date" date NOT NULL,
	"slot" text DEFAULT 'main' NOT NULL,
	"status" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"error" text,
	"detail" jsonb,
	CONSTRAINT "job_runs_status_ck" CHECK (status IN ('started', 'succeeded', 'failed', 'skipped'))
);
--> statement-breakpoint
CREATE TABLE "llm_calls" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "llm_calls_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"run_id" integer,
	"stage" text NOT NULL,
	"prompt_version" text,
	"model" text NOT NULL,
	"tokens_in" integer DEFAULT 0 NOT NULL,
	"tokens_out" integer DEFAULT 0 NOT NULL,
	"cost_usd" numeric(14, 4) DEFAULT 0 NOT NULL,
	"latency_ms" integer,
	"status" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"trace_id" text,
	"pricing_source_date" date
);
--> statement-breakpoint
CREATE TABLE "news_items" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "news_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"source_id" integer NOT NULL,
	"external_id" text,
	"url" text NOT NULL,
	"title" text NOT NULL,
	"publisher" text,
	"published_at" timestamp with time zone,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"excerpt" text,
	"content_hash" text,
	"tickers" text[] DEFAULT '{}'::text[] NOT NULL,
	"url_status" integer,
	"url_checked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "orders_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"alpaca_order_id" text,
	"client_order_id" text NOT NULL,
	"trade_id" integer,
	"side" text NOT NULL,
	"qty" integer NOT NULL,
	"type" text NOT NULL,
	"status" text NOT NULL,
	"filled_avg_price" numeric(14, 4),
	"submitted_at" timestamp with time zone,
	"filled_at" timestamp with time zone,
	"raw" jsonb,
	"purpose" text,
	"time_in_force" text,
	"stop_price" numeric(14, 4),
	"filled_qty" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_side_ck" CHECK (side IN ('buy', 'sell')),
	CONSTRAINT "orders_qty_ck" CHECK ("orders"."qty" > 0 AND "orders"."filled_qty" >= 0 AND "orders"."filled_qty" <= "orders"."qty"),
	CONSTRAINT "orders_purpose_ck" CHECK ("orders"."purpose" IS NULL OR purpose IN ('entry', 'exit', 'stop'))
);
--> statement-breakpoint
CREATE TABLE "pending_confirmations" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pending_confirmations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"ref_code" text NOT NULL,
	"kind" text NOT NULL,
	"tier" integer NOT NULL,
	"patch" jsonb,
	"risk_numbers" jsonb,
	"status" text DEFAULT 'pending' NOT NULL,
	"rounds" integer DEFAULT 0 NOT NULL,
	"thread_message_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_question_at" timestamp with time zone,
	"reminder_count" integer DEFAULT 0 NOT NULL,
	"last_reminded_at" timestamp with time zone,
	"closes_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"rule_version_id" integer,
	CONSTRAINT "pending_confirmations_kind_ck" CHECK (kind IN ('rule_change', 'trade_request')),
	CONSTRAINT "pending_confirmations_status_ck" CHECK (status IN ('pending', 'accepted', 'declined', 'superseded', 'expired')),
	CONSTRAINT "pending_confirmations_tier_ck" CHECK ("pending_confirmations"."tier" BETWEEN 1 AND 3),
	CONSTRAINT "pending_confirmations_counts_ck" CHECK ("pending_confirmations"."rounds" >= 0 AND "pending_confirmations"."reminder_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "portfolio_snapshots" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "portfolio_snapshots_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"taken_at" timestamp with time zone DEFAULT now() NOT NULL,
	"equity" numeric(14, 4) NOT NULL,
	"cash" numeric(14, 4) NOT NULL,
	"positions_value" numeric(14, 4) NOT NULL,
	"positions" jsonb NOT NULL,
	"spy_price" numeric(14, 4)
);
--> statement-breakpoint
CREATE TABLE "risk_events" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "risk_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"cycle_id" integer,
	"ticker" text,
	"rule_id" text NOT NULL,
	"detail" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rule_versions" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "rule_versions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"effective_from" timestamp with time zone NOT NULL,
	"created_by" text NOT NULL,
	"source_email_id" integer,
	"params" jsonb NOT NULL,
	"custom_instructions" text[] DEFAULT '{}'::text[] NOT NULL,
	"note" text,
	CONSTRAINT "rule_versions_created_by_ck" CHECK (created_by IN ('system', 'email'))
);
--> statement-breakpoint
CREATE TABLE "source_trust_history" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "source_trust_history_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"source_id" integer NOT NULL,
	"old" double precision NOT NULL,
	"new" double precision NOT NULL,
	"trade_id" integer,
	"reason" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"exit_reason_code" text,
	"market_move_pct" numeric(9, 4)
);
--> statement-breakpoint
CREATE TABLE "sources" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sources_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"domain" text NOT NULL,
	"tier" integer,
	"paywalled" boolean DEFAULT false NOT NULL,
	"excluded" boolean DEFAULT false NOT NULL,
	"base_trust" double precision NOT NULL,
	"current_trust" double precision NOT NULL,
	"n_credited" integer DEFAULT 0 NOT NULL,
	"n_wins" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "sources_tier_ck" CHECK (("sources"."excluded" AND "sources"."tier" IS NULL) OR (NOT "sources"."excluded" AND "sources"."tier" BETWEEN 1 AND 4)),
	CONSTRAINT "sources_trust_ck" CHECK ("sources"."base_trust" BETWEEN 0 AND 1 AND "sources"."current_trust" BETWEEN 0 AND 1),
	CONSTRAINT "sources_counts_ck" CHECK ("sources"."n_credited" >= 0 AND "sources"."n_wins" >= 0 AND "sources"."n_wins" <= "sources"."n_credited")
);
--> statement-breakpoint
CREATE TABLE "state_transitions" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "state_transitions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"machine" text NOT NULL,
	"entity_id" integer NOT NULL,
	"from_state" text,
	"to_state" text NOT NULL,
	"reason" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "state_transitions_machine_ck" CHECK (machine IN ('trade', 'confirmation', 'job'))
);
--> statement-breakpoint
CREATE TABLE "ticker_profiles" (
	"ticker" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"sector" text,
	"industry" text,
	"cached_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trades" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "trades_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"trade_code" text NOT NULL,
	"ticker" text NOT NULL,
	"status" text NOT NULL,
	"conviction_tier" text,
	"quant_score" double precision,
	"primary_event_id" integer,
	"supporting_event_ids" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"entry_reason" text,
	"entry_client_order_id" text,
	"entry_qty" integer,
	"entry_price" numeric(14, 4),
	"entry_at" timestamp with time zone,
	"stop_price" numeric(14, 4),
	"exit_deadline_date" date,
	"exit_reason_code" text,
	"exit_reason_text" text,
	"exit_price" numeric(14, 4),
	"exit_at" timestamp with time zone,
	"pnl_usd" numeric(14, 4),
	"pnl_pct" numeric(9, 4),
	"trust_used" double precision,
	"rule_version_id" integer,
	"risk_snapshot" jsonb,
	"decision_call_id" integer,
	"market_move_pct" numeric(9, 4),
	"cycle_id" integer,
	"exit_client_order_id" text,
	"stop_client_order_id" text,
	"exit_qty" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trades_status_ck" CHECK (status IN ('planned', 'submitted', 'open', 'closing', 'closed', 'rejected', 'cancelled')),
	CONSTRAINT "trades_tier_ck" CHECK ("trades"."conviction_tier" IS NULL OR "trades"."conviction_tier" IN ('A', 'B', 'C')),
	CONSTRAINT "trades_exit_reason_ck" CHECK ("trades"."exit_reason_code" IS NULL OR exit_reason_code IN ('time_limit', 'stop_loss', 'take_profit', 'adverse_news', 'rule_change', 'cap_protection', 'halt', 'pilot_end')),
	CONSTRAINT "trades_qty_ck" CHECK (("trades"."entry_qty" IS NULL OR "trades"."entry_qty" > 0) AND ("trades"."exit_qty" IS NULL OR "trades"."exit_qty" > 0)),
	CONSTRAINT "trades_event_and_reason_ck" CHECK ("trades"."status" IN ('planned', 'rejected', 'cancelled') OR ("trades"."primary_event_id" IS NOT NULL AND "trades"."entry_reason" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "emails" ADD CONSTRAINT "emails_rule_version_id_rule_versions_id_fk" FOREIGN KEY ("rule_version_id") REFERENCES "public"."rule_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_news_item_id_news_items_id_fk" FOREIGN KEY ("news_item_id") REFERENCES "public"."news_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_calls" ADD CONSTRAINT "llm_calls_run_id_job_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."job_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "news_items" ADD CONSTRAINT "news_items_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_trade_id_trades_id_fk" FOREIGN KEY ("trade_id") REFERENCES "public"."trades"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_confirmations" ADD CONSTRAINT "pending_confirmations_rule_version_id_rule_versions_id_fk" FOREIGN KEY ("rule_version_id") REFERENCES "public"."rule_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_events" ADD CONSTRAINT "risk_events_cycle_id_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rule_versions" ADD CONSTRAINT "rule_versions_source_email_id_emails_id_fk" FOREIGN KEY ("source_email_id") REFERENCES "public"."emails"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_trust_history" ADD CONSTRAINT "source_trust_history_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_trust_history" ADD CONSTRAINT "source_trust_history_trade_id_trades_id_fk" FOREIGN KEY ("trade_id") REFERENCES "public"."trades"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trades" ADD CONSTRAINT "trades_primary_event_id_events_id_fk" FOREIGN KEY ("primary_event_id") REFERENCES "public"."events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trades" ADD CONSTRAINT "trades_rule_version_id_rule_versions_id_fk" FOREIGN KEY ("rule_version_id") REFERENCES "public"."rule_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trades" ADD CONSTRAINT "trades_decision_call_id_llm_calls_id_fk" FOREIGN KEY ("decision_call_id") REFERENCES "public"."llm_calls"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trades" ADD CONSTRAINT "trades_cycle_id_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "brake_events_at_idx" ON "brake_events" USING btree ("at");--> statement-breakpoint
CREATE INDEX "cycles_date_idx" ON "cycles" USING btree ("trading_date");--> statement-breakpoint
CREATE UNIQUE INDEX "emails_message_id_uq" ON "emails" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "emails_received_at_idx" ON "emails" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "events_news_item_idx" ON "events" USING btree ("news_item_id");--> statement-breakpoint
CREATE INDEX "events_ticker_idx" ON "events" USING btree ("ticker");--> statement-breakpoint
CREATE UNIQUE INDEX "families_label_uq" ON "families" USING btree ("label");--> statement-breakpoint
CREATE INDEX "fetch_cache_url_idx" ON "fetch_cache" USING btree ("url","fetched_at");--> statement-breakpoint
CREATE UNIQUE INDEX "job_runs_name_date_slot_uq" ON "job_runs" USING btree ("job_name","trading_date","slot");--> statement-breakpoint
CREATE INDEX "llm_calls_run_idx" ON "llm_calls" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "llm_calls_at_idx" ON "llm_calls" USING btree ("at");--> statement-breakpoint
CREATE UNIQUE INDEX "news_items_source_external_uq" ON "news_items" USING btree ("source_id","external_id");--> statement-breakpoint
CREATE INDEX "news_items_published_idx" ON "news_items" USING btree ("published_at");--> statement-breakpoint
CREATE INDEX "news_items_hash_idx" ON "news_items" USING btree ("content_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_client_order_id_uq" ON "orders" USING btree ("client_order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_alpaca_order_id_uq" ON "orders" USING btree ("alpaca_order_id");--> statement-breakpoint
CREATE INDEX "orders_trade_idx" ON "orders" USING btree ("trade_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pending_confirmations_ref_uq" ON "pending_confirmations" USING btree ("ref_code");--> statement-breakpoint
CREATE INDEX "pending_confirmations_status_idx" ON "pending_confirmations" USING btree ("status");--> statement-breakpoint
CREATE INDEX "portfolio_snapshots_taken_idx" ON "portfolio_snapshots" USING btree ("taken_at");--> statement-breakpoint
CREATE INDEX "risk_events_cycle_idx" ON "risk_events" USING btree ("cycle_id");--> statement-breakpoint
CREATE INDEX "risk_events_at_idx" ON "risk_events" USING btree ("at");--> statement-breakpoint
CREATE INDEX "rule_versions_effective_idx" ON "rule_versions" USING btree ("effective_from");--> statement-breakpoint
CREATE INDEX "source_trust_history_source_idx" ON "source_trust_history" USING btree ("source_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "sources_domain_uq" ON "sources" USING btree ("domain");--> statement-breakpoint
CREATE INDEX "state_transitions_entity_idx" ON "state_transitions" USING btree ("machine","entity_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "trades_trade_code_uq" ON "trades" USING btree ("trade_code");--> statement-breakpoint
CREATE UNIQUE INDEX "trades_entry_client_order_uq" ON "trades" USING btree ("entry_client_order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "trades_one_open_per_ticker_uq" ON "trades" USING btree ("ticker") WHERE "trades"."status" IN ('planned', 'submitted', 'open', 'closing');--> statement-breakpoint
CREATE INDEX "trades_status_idx" ON "trades" USING btree ("status");--> statement-breakpoint
CREATE INDEX "trades_deadline_idx" ON "trades" USING btree ("exit_deadline_date");