CREATE TABLE "task_group_territories" (
	"group_id" uuid NOT NULL,
	"territory_id" uuid NOT NULL,
	CONSTRAINT "task_group_territories_group_id_territory_id_pk" PRIMARY KEY("group_id","territory_id")
);
--> statement-breakpoint
ALTER TABLE "task_groups" DROP CONSTRAINT "task_groups_territory_id_territories_id_fk";
--> statement-breakpoint
ALTER TABLE "task_group_territories" ADD CONSTRAINT "task_group_territories_group_id_task_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."task_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_group_territories" ADD CONSTRAINT "task_group_territories_territory_id_territories_id_fk" FOREIGN KEY ("territory_id") REFERENCES "public"."territories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_group_territories_territory_idx" ON "task_group_territories" USING btree ("territory_id");--> statement-breakpoint
-- Keep every group's region: the old single region becomes its one link.
INSERT INTO "task_group_territories" ("group_id", "territory_id") SELECT "id", "territory_id" FROM "task_groups" WHERE "territory_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "task_groups" DROP COLUMN "territory_id";