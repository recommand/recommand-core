CREATE TABLE "principal_global_permissions" (
	"principal_type" "principal_types" NOT NULL,
	"principal_id" text NOT NULL,
	"permission_id" text NOT NULL,
	"granted_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "principal_global_permissions_principal_type_principal_id_permission_id_pk" PRIMARY KEY("principal_type","principal_id","permission_id")
);
--> statement-breakpoint
-- Existing keys could use every global permission their owner holds, so they get
-- the ones their owner holds explicitly and keep working as before. Admins hold
-- every global permission without rows; the package that registers a global
-- permission gives it to admins' keys. Expired keys can't authenticate any more,
-- so they get none. `expires_at` has no time zone and holds UTC.
INSERT INTO "principal_global_permissions" ("principal_type", "principal_id", "permission_id", "granted_by_user_id")
SELECT 'api_key', keys."id", permissions."permission_id", keys."user_id"
FROM "api_keys" AS keys
INNER JOIN "user_global_permissions" AS permissions ON permissions."user_id" = keys."user_id"
WHERE keys."expires_at" IS NULL OR keys."expires_at" > now() AT TIME ZONE 'UTC'
ON CONFLICT DO NOTHING;
