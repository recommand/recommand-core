-- Cleanup: remove the team permissions of users who are no longer a member of the team.
-- Removing a team member also deletes their permissions now. Members removed before that
-- change left theirs behind: they give nothing without a membership, but would apply again
-- if the user were re-added, next to the roles they are invited with.
-- Permissions of global admins are kept, since they can be given some without being a member.
-- The audit log keeps what was removed.
WITH "removed" AS (
  DELETE FROM "user_permissions" p
  USING "users" u
  WHERE u."id" = p."user_id"
    AND NOT u."is_admin"
    AND NOT EXISTS (
      SELECT 1
      FROM "team_members" m
      WHERE m."user_id" = p."user_id" AND m."team_id" = p."team_id"
    )
  RETURNING p."user_id", p."team_id", p."permission_id"
)
INSERT INTO "audit_events" ("id", "action", "subsystem", "team_id", "object_type", "object_id", "reason_code", "before", "metadata")
SELECT
  'aud_' || replace(gen_random_uuid()::text, '-', ''),
  'revoke_access',
  'core.permissions',
  r."team_id",
  'core.user_permission',
  r."user_id",
  'user_not_team_member',
  jsonb_build_object(
    'permissionIds', jsonb_agg(r."permission_id" ORDER BY r."permission_id"),
    'teamId', r."team_id",
    'userId', r."user_id"
  ),
  jsonb_build_object('source', 'migration', 'migration', '20261229135242_remove_leftover_member_permissions')
FROM "removed" r
GROUP BY r."team_id", r."user_id";
