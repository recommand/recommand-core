CREATE TYPE "public"."resource_scope_accesses" AS ENUM('all', 'selected');--> statement-breakpoint
CREATE TABLE "principal_permission_resource_scopes" (
	"principal_type" "principal_types" NOT NULL,
	"principal_id" text NOT NULL,
	"team_id" text NOT NULL,
	"permission_id" text NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "principal_permission_resource_scopes_pk" PRIMARY KEY("principal_type","principal_id","team_id","permission_id","resource_type","resource_id")
);
--> statement-breakpoint
ALTER TABLE "oauth_authorization_codes" ADD COLUMN "resource_scopes" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "principal_permissions" ADD COLUMN "resource_scope_access" "resource_scope_accesses" DEFAULT 'all' NOT NULL;--> statement-breakpoint
ALTER TABLE "principal_permission_resource_scopes" ADD CONSTRAINT "principal_permission_resource_scopes_grant_fk" FOREIGN KEY ("principal_type","principal_id","team_id","permission_id") REFERENCES "public"."principal_permissions"("principal_type","principal_id","team_id","permission_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "principal_permission_resource_scopes_resource_idx" ON "principal_permission_resource_scopes" USING btree ("resource_type","resource_id");