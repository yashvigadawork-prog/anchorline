ALTER TABLE "orders" ADD COLUMN "send_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "risk_events" ADD COLUMN "severity" text DEFAULT 'medium' NOT NULL;--> statement-breakpoint
ALTER TABLE "risk_events" ADD CONSTRAINT "risk_events_severity_ck" CHECK (severity IN ('low', 'medium', 'high'));