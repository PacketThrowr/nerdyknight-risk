ALTER TABLE "submissions" ALTER COLUMN "status" SET DEFAULT 'pending';--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "discord_channel_id" text;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "discord_thread_id" text;--> statement-breakpoint
ALTER TABLE "submissions" ADD COLUMN "discord_message_id" text;--> statement-breakpoint
ALTER TABLE "task_groups" ADD COLUMN "territory_id" uuid;--> statement-breakpoint
ALTER TABLE "territories" ADD COLUMN "discord_channel_id" text;--> statement-breakpoint
ALTER TABLE "task_groups" ADD CONSTRAINT "task_groups_territory_id_territories_id_fk" FOREIGN KEY ("territory_id") REFERENCES "public"."territories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "territories" ADD CONSTRAINT "territories_discord_channel_id_unique" UNIQUE("discord_channel_id");--> statement-breakpoint
-- Task groups now belong to a map region (territory). Carry a group across where its old Region held exactly one territory.
UPDATE "task_groups" g SET "territory_id" = (SELECT t.id FROM "territories" t WHERE t.region_id = g.region_id)
WHERE g.region_id IS NOT NULL AND (SELECT count(*) FROM "territories" t WHERE t.region_id = g.region_id) = 1;
