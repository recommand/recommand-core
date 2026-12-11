-- An admin's API key now passes `requireAdmin` only when the key holds `core.admin`.
-- Every admin's key passed before, so their existing keys get it and keep working
-- as before. Expired keys can't authenticate any more, so they get none.
-- `expires_at` has no time zone and holds UTC.
INSERT INTO "principal_global_permissions" ("principal_type", "principal_id", "permission_id", "granted_by_user_id")
SELECT 'api_key', keys."id", 'core.admin', keys."user_id"
FROM "api_keys" AS keys
INNER JOIN "users" ON "users"."id" = keys."user_id"
WHERE "users"."is_admin" = true
AND (keys."expires_at" IS NULL OR keys."expires_at" > now() AT TIME ZONE 'UTC')
ON CONFLICT DO NOTHING;
