-- Custom migration (drizzle-kit generate --custom). Spec 7.6: every state change leaves an audit row,
-- and Part 11.2: old rule versions are never overwritten. Block UPDATE and DELETE on both tables.
CREATE FUNCTION forbid_modify() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER state_transitions_append_only BEFORE UPDATE OR DELETE ON state_transitions
  FOR EACH ROW EXECUTE FUNCTION forbid_modify();
--> statement-breakpoint
CREATE TRIGGER rule_versions_append_only BEFORE UPDATE OR DELETE ON rule_versions
  FOR EACH ROW EXECUTE FUNCTION forbid_modify();
