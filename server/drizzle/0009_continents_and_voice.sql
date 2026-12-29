ALTER TABLE "regions" ADD COLUMN "discord_category_id" text;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "discord_voice_channel_id" text;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_discord_voice_channel_id_unique" UNIQUE("discord_voice_channel_id");