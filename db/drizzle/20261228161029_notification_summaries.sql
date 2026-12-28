CREATE TYPE "public"."notification_summary_frequency" AS ENUM('weekdays', 'weekly');--> statement-breakpoint
CREATE TABLE "notification_summaries" (
	"id" text PRIMARY KEY NOT NULL,
	"team_id" text NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"frequency" "notification_summary_frequency" NOT NULL,
	"weekday" integer NOT NULL,
	"hour" integer NOT NULL,
	"time_zone" text NOT NULL,
	"next_at" timestamp with time zone NOT NULL,
	"summarized_until" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_summary_deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"summary_id" text NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"status" "notification_delivery_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"attempt_log" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"retry_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_until" timestamp with time zone,
	"last_error" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_summary_items" (
	"notification_id" text NOT NULL,
	"summary_id" text NOT NULL,
	"delivery_id" text,
	CONSTRAINT "notification_summary_items_notification_id_summary_id_pk" PRIMARY KEY("notification_id","summary_id")
);
--> statement-breakpoint
CREATE TABLE "notification_summary_kinds" (
	"summary_id" text NOT NULL,
	"team_id" text NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	CONSTRAINT "notification_summary_kinds_team_id_user_id_kind_summary_id_pk" PRIMARY KEY("team_id","user_id","kind","summary_id")
);
--> statement-breakpoint
ALTER TABLE "notification_summaries" ADD CONSTRAINT "notification_summaries_member_fk" FOREIGN KEY ("team_id","user_id") REFERENCES "public"."team_members"("team_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_summary_deliveries" ADD CONSTRAINT "notification_summary_deliveries_summary_id_notification_summaries_id_fk" FOREIGN KEY ("summary_id") REFERENCES "public"."notification_summaries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_summary_items" ADD CONSTRAINT "notification_summary_items_notification_id_notifications_id_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."notifications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_summary_items" ADD CONSTRAINT "notification_summary_items_summary_id_notification_summaries_id_fk" FOREIGN KEY ("summary_id") REFERENCES "public"."notification_summaries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_summary_items" ADD CONSTRAINT "notification_summary_items_delivery_id_notification_summary_deliveries_id_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."notification_summary_deliveries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_summary_kinds" ADD CONSTRAINT "notification_summary_kinds_summary_id_notification_summaries_id_fk" FOREIGN KEY ("summary_id") REFERENCES "public"."notification_summaries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_summary_kinds" ADD CONSTRAINT "notification_summary_kinds_preference_fk" FOREIGN KEY ("team_id","user_id","kind") REFERENCES "public"."notification_team_preferences"("team_id","user_id","kind") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_summaries_next_idx" ON "notification_summaries" USING btree ("next_at");--> statement-breakpoint
CREATE INDEX "notification_summaries_member_idx" ON "notification_summaries" USING btree ("team_id","user_id","created_at");--> statement-breakpoint
CREATE INDEX "notification_summary_deliveries_ready_idx" ON "notification_summary_deliveries" USING btree ("status","retry_at");--> statement-breakpoint
CREATE INDEX "notification_summary_deliveries_summary_idx" ON "notification_summary_deliveries" USING btree ("summary_id","created_at");--> statement-breakpoint
CREATE INDEX "notification_summary_items_summary_idx" ON "notification_summary_items" USING btree ("summary_id","delivery_id");--> statement-breakpoint
CREATE INDEX "notification_summary_items_delivery_idx" ON "notification_summary_items" USING btree ("delivery_id");--> statement-breakpoint
CREATE INDEX "notification_summary_kinds_summary_idx" ON "notification_summary_kinds" USING btree ("summary_id");