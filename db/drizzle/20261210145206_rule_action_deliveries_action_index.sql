-- IF NOT EXISTS: an earlier draft of this migration ran under another file name on
-- some development databases, which already have the index.
CREATE INDEX IF NOT EXISTS "rule_action_deliveries_action_created_idx" ON "rule_action_deliveries" USING btree ("rule_id","action_index","created_at");
