ALTER TABLE "llm_calls" ADD COLUMN "prompt_name" text;--> statement-breakpoint
ALTER TABLE "llm_calls" ADD COLUMN "output_json" jsonb;