CREATE TABLE "notification_team_preferences" (
	"team_id" text NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"channels" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_team_preferences_team_id_user_id_kind_pk" PRIMARY KEY("team_id","user_id","kind")
);
--> statement-breakpoint
ALTER TABLE "notification_team_preferences" ADD CONSTRAINT "notification_team_preferences_member_fk" FOREIGN KEY ("team_id","user_id") REFERENCES "public"."team_members"("team_id","user_id") ON DELETE cascade ON UPDATE no action;