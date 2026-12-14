-- Read-only role for the public dashboard (spec Part 5.2, 17.2). Run ONCE per database, after migrations.
-- Run it as the database owner. Idempotent: safe to run again after a new migration adds tables.
--
-- Before running: replace CHANGE_ME_PASSWORD (in every place it appears, at most 2) with a long random password.
-- Never paste that password into chat, git or any file. It goes into DATABASE_URL_READONLY only.
--
-- Rules: SELECT only. No write rights. No access to: emails.body, from_addr, to_addr, subject,
-- in_reply_to, message_id, auth_results; orders.raw; job_runs.error and detail; llm_calls
-- (except the cost columns); pending_confirmations.thread_message_ids; fetch_cache; state_transitions. Tables not listed below stay invisible (new tables are not
-- readable until added here on purpose).

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anchorline_readonly') THEN
    CREATE ROLE anchorline_readonly LOGIN PASSWORD 'CHANGE_ME_PASSWORD'
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END
$$;

-- Start from nothing, then grant.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anchorline_readonly;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anchorline_readonly;
GRANT USAGE ON SCHEMA public TO anchorline_readonly;

GRANT SELECT ON
  rule_versions, sources, source_trust_history, news_items, events, ticker_profiles, cycles,
  trades, risk_events, portfolio_snapshots, api_usage, brake_events, families
TO anchorline_readonly;

-- Column-level grants: the sensitive columns are left out on purpose.
GRANT SELECT (id, trade_id, alpaca_order_id, client_order_id, side, qty, type, status, filled_avg_price,
              submitted_at, filled_at, purpose, time_in_force, stop_price, filled_qty, created_at, updated_at)
  ON orders TO anchorline_readonly;
GRANT SELECT (id, job_name, trading_date, slot, status, started_at, finished_at)
  ON job_runs TO anchorline_readonly;
GRANT SELECT (id, ref_code, kind, tier, patch, risk_numbers, status, rounds, created_at, last_question_at,
              reminder_count, last_reminded_at, closes_at, resolved_at, rule_version_id)
  ON pending_confirmations TO anchorline_readonly;
-- AI cost record only: no prompt names, outputs, run ids or trace ids.
GRANT SELECT (id, stage, prompt_version, model, tokens_in, tokens_out, cost_usd, status, at)
  ON llm_calls TO anchorline_readonly;
-- Email log shows sender DOMAIN, date, category and what was done. Nothing else.
GRANT SELECT (id, direction, from_domain, received_at, sent_at, category, verification, action_taken, rule_version_id)
  ON emails TO anchorline_readonly;
