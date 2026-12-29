ALTER TABLE "task_groups" DROP CONSTRAINT "task_groups_region_id_regions_id_fk";
--> statement-breakpoint
ALTER TABLE "task_groups" DROP COLUMN "region_id";