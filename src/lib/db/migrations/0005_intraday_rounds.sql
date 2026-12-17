DROP INDEX "cycles_trading_date_uq";--> statement-breakpoint
ALTER TABLE "cycles" ADD COLUMN "round" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "cycles_trading_date_round_uq" ON "cycles" USING btree ("trading_date","round");