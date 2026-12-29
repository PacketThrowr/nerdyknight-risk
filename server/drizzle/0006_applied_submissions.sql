ALTER TABLE "submissions" ALTER COLUMN "status" SET DEFAULT 'applied';--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "revert_note" text;