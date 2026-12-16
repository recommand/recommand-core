CREATE TABLE "api_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"team_id" text NOT NULL,
	"api_key_id" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"method" text NOT NULL,
	"route" text NOT NULL,
	"path" text NOT NULL,
	"query" text,
	"status" integer NOT NULL,
	"duration_ms" integer NOT NULL,
	"object_type" text,
	"object_id" text,
	"error_message" text,
	"request_body" text,
	"request_body_size" integer
);
--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "last_used_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "api_requests" ADD CONSTRAINT "api_requests_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "api_requests_team_occurred_at_idx" ON "api_requests" USING btree ("team_id","occurred_at" DESC NULLS LAST,"status","duration_ms","api_key_id","method");--> statement-breakpoint
CREATE INDEX "api_requests_team_api_key_occurred_at_idx" ON "api_requests" USING btree ("team_id","api_key_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "api_requests_team_object_idx" ON "api_requests" USING btree ("team_id","object_type","object_id");--> statement-breakpoint
CREATE INDEX "api_requests_occurred_at_idx" ON "api_requests" USING btree ("occurred_at");