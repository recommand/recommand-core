ALTER TYPE "public"."auth_challenge_types" ADD VALUE 'confirmation' BEFORE 'login';--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "password_hash" DROP NOT NULL;