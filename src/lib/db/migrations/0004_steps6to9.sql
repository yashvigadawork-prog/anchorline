ALTER TABLE "cycles" ADD COLUMN "stage" text DEFAULT 'sync' NOT NULL;--> statement-breakpoint
ALTER TABLE "cycles" ADD COLUMN "shortlist" jsonb;--> statement-breakpoint
ALTER TABLE "cycles" ADD COLUMN "decision_call_id" integer;--> statement-breakpoint
ALTER TABLE "cycles" ADD COLUMN "started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cycles" ADD COLUMN "updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "emails" ADD COLUMN "imap_uid" integer;--> statement-breakpoint
ALTER TABLE "emails" ADD COLUMN "trading_date" date;--> statement-breakpoint
ALTER TABLE "emails" ADD COLUMN "confirmation_id" integer;--> statement-breakpoint
ALTER TABLE "news_items" ADD COLUMN "cycle_id" integer;--> statement-breakpoint
ALTER TABLE "news_items" ADD COLUMN "extract_status" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "news_items" ADD COLUMN "extract_reason" text;--> statement-breakpoint
ALTER TABLE "pending_confirmations" ADD COLUMN "field" text;--> statement-breakpoint
ALTER TABLE "pending_confirmations" ADD COLUMN "ticker" text;--> statement-breakpoint
ALTER TABLE "pending_confirmations" ADD COLUMN "source_email_id" integer;--> statement-breakpoint
ALTER TABLE "pending_confirmations" ADD COLUMN "used_cycle_id" integer;--> statement-breakpoint
ALTER TABLE "portfolio_snapshots" ADD COLUMN "trading_date" date;--> statement-breakpoint
ALTER TABLE "portfolio_snapshots" ADD COLUMN "kind" text;--> statement-breakpoint
ALTER TABLE "trades" ADD COLUMN "learned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cycles" ADD CONSTRAINT "cycles_decision_call_id_llm_calls_id_fk" FOREIGN KEY ("decision_call_id") REFERENCES "public"."llm_calls"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emails" ADD CONSTRAINT "emails_confirmation_id_pending_confirmations_id_fk" FOREIGN KEY ("confirmation_id") REFERENCES "public"."pending_confirmations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "news_items" ADD CONSTRAINT "news_items_cycle_id_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_confirmations" ADD CONSTRAINT "pending_confirmations_source_email_id_emails_id_fk" FOREIGN KEY ("source_email_id") REFERENCES "public"."emails"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_confirmations" ADD CONSTRAINT "pending_confirmations_used_cycle_id_cycles_id_fk" FOREIGN KEY ("used_cycle_id") REFERENCES "public"."cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cycles_trading_date_uq" ON "cycles" USING btree ("trading_date");--> statement-breakpoint
CREATE UNIQUE INDEX "source_trust_history_source_trade_uq" ON "source_trust_history" USING btree ("source_id","trade_id") WHERE "source_trust_history"."trade_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "cycles" ADD CONSTRAINT "cycles_stage_ck" CHECK (stage IN ('sync', 'collect', 'extract', 'shortlist', 'plan', 'ready', 'quiet', 'failed'));--> statement-breakpoint
ALTER TABLE "news_items" ADD CONSTRAINT "news_items_extract_status_ck" CHECK (extract_status IN ('pending', 'done', 'dropped', 'failed'));--> statement-breakpoint
ALTER TABLE "portfolio_snapshots" ADD CONSTRAINT "portfolio_snapshots_kind_ck" CHECK ("portfolio_snapshots"."kind" IS NULL OR kind IN ('open', 'monitor', 'postclose'));