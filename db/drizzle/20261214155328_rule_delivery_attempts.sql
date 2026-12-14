CREATE TABLE "rule_action_delivery_attempts" (
	"id" text PRIMARY KEY NOT NULL,
	"delivery_id" text NOT NULL,
	"team_id" text NOT NULL,
	"attempt" integer NOT NULL,
	"target" text NOT NULL,
	"succeeded" boolean NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"duration_ms" integer NOT NULL,
	"response_status" integer,
	"response_body" text,
	"response_body_truncated" boolean DEFAULT false NOT NULL,
	"error" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Existing deliveries take what their event is about from the event they carry, and
-- where they go from their rule's action as it is now.
ALTER TABLE "rule_action_deliveries" ADD COLUMN "aggregate_type" text;--> statement-breakpoint
ALTER TABLE "rule_action_deliveries" ADD COLUMN "aggregate_id" text;--> statement-breakpoint
ALTER TABLE "rule_action_deliveries" ADD COLUMN "target" text;--> statement-breakpoint
UPDATE "rule_action_deliveries" SET "aggregate_type" = "payload" ->> 'aggregateType', "aggregate_id" = "payload" ->> 'aggregateId';--> statement-breakpoint
ALTER TABLE "rule_action_deliveries" ALTER COLUMN "aggregate_type" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "rule_action_deliveries" ALTER COLUMN "aggregate_id" SET NOT NULL;--> statement-breakpoint
UPDATE "rule_action_deliveries" AS "delivery"
SET "target" = CASE "rules"."actions" -> "delivery"."action_index" ->> 'type'
  WHEN 'webhook' THEN "rules"."actions" -> "delivery"."action_index" -> 'config' ->> 'url'
  WHEN 'email' THEN (
    SELECT string_agg("address", ', ')
    FROM jsonb_array_elements_text("rules"."actions" -> "delivery"."action_index" -> 'config' -> 'to') AS "address"
  )
END
FROM "rules"
WHERE "rules"."id" = "delivery"."rule_id";--> statement-breakpoint
ALTER TABLE "rule_action_deliveries" ADD COLUMN "last_duration_ms" integer;--> statement-breakpoint
ALTER TABLE "rule_action_delivery_attempts" ADD CONSTRAINT "rule_action_delivery_attempts_delivery_id_rule_action_deliveries_id_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."rule_action_deliveries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rule_action_delivery_attempts_delivery_idx" ON "rule_action_delivery_attempts" USING btree ("delivery_id","attempt");--> statement-breakpoint
CREATE INDEX "rule_action_delivery_attempts_created_idx" ON "rule_action_delivery_attempts" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "rule_action_deliveries_team_created_idx" ON "rule_action_deliveries" USING btree ("team_id","created_at","id");--> statement-breakpoint
CREATE INDEX "rule_action_deliveries_aggregate_idx" ON "rule_action_deliveries" USING btree ("team_id","aggregate_type","aggregate_id","created_at");