-- On a database with many API keys, the keys' permissions can be filled in batches
-- before this migration runs, so it accepts the type, table, constraint and index
-- existing already.
DO $$ BEGIN
 CREATE TYPE "public"."principal_types" AS ENUM('api_key');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "principal_permissions" (
	"principal_type" "principal_types" NOT NULL,
	"principal_id" text NOT NULL,
	"team_id" text NOT NULL,
	"permission_id" text NOT NULL,
	"granted_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "principal_permissions_principal_type_principal_id_team_id_permission_id_pk" PRIMARY KEY("principal_type","principal_id","team_id","permission_id")
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "principal_permissions" ADD CONSTRAINT "principal_permissions_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "principal_permissions_principal_idx" ON "principal_permissions" USING btree ("principal_type","principal_id","team_id");--> statement-breakpoint
-- The routes these permissions now guard were open to every member, so every
-- member gets them, as a member who joins later does.
INSERT INTO "user_permissions" ("user_id", "team_id", "permission_id")
SELECT members."user_id", members."team_id", permissions."permission_id"
FROM "team_members" AS members
CROSS JOIN (VALUES
  ('core.api_keys.delete'),
  ('core.api_keys.read'),
  ('core.api_keys.write'),
  ('core.members.read'),
  ('core.rules.delete'),
  ('core.rules.read'),
  ('core.rules.write')
) AS permissions("permission_id")
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- Keys deleted after their permissions were filled leave rows behind, since nothing
-- ties those rows to api_keys, and no key can use them.
DELETE FROM "principal_permissions" AS filled
WHERE filled."principal_type" = 'api_key'
AND NOT EXISTS (SELECT FROM "api_keys" AS keys WHERE keys."id" = filled."principal_id");--> statement-breakpoint
-- Existing keys get their owner's team permissions, so they keep working as before.
-- Admins hold every team permission without rows, so their keys get them explicitly.
-- Expired keys can't be used any more and get nothing; their expiry is stored in UTC.
-- A key with permissions already was filled before this migration. One statement
-- covers both sources, so the owner's rows don't hide the admin's.
WITH "pending_keys" AS (
  SELECT keys."id", keys."team_id", keys."user_id"
  FROM "api_keys" AS keys
  WHERE (keys."expires_at" IS NULL OR keys."expires_at" > now() AT TIME ZONE 'UTC')
  AND NOT EXISTS (
    SELECT FROM "principal_permissions" AS existing
    WHERE existing."principal_type" = 'api_key' AND existing."principal_id" = keys."id" AND existing."team_id" = keys."team_id"
  )
)
INSERT INTO "principal_permissions" ("principal_type", "principal_id", "team_id", "permission_id", "granted_by_user_id")
SELECT 'api_key', granted."principal_id", granted."team_id", granted."permission_id", granted."user_id"
FROM (
  SELECT keys."id" AS "principal_id", keys."team_id", keys."user_id", permissions."permission_id"
  FROM "pending_keys" AS keys
  INNER JOIN "user_permissions" AS permissions
  ON permissions."user_id" = keys."user_id" AND permissions."team_id" = keys."team_id"
  UNION
  SELECT keys."id", keys."team_id", keys."user_id", permissions."permission_id"
  FROM "pending_keys" AS keys
  INNER JOIN "users" ON "users"."id" = keys."user_id"
  CROSS JOIN (VALUES
    ('core.api_keys.delete'),
    ('core.api_keys.read'),
    ('core.api_keys.write'),
    ('core.members.read'),
    ('core.rules.delete'),
    ('core.rules.read'),
    ('core.rules.write'),
    ('core.team.manage')
  ) AS permissions("permission_id")
  WHERE "users"."is_admin" = true
) AS granted
ON CONFLICT DO NOTHING;
