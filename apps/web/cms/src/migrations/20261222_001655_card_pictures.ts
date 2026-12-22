import type { MigrateDownArgs, MigrateUpArgs } from "@payloadcms/db-postgres";
import { sql } from "@payloadcms/db-postgres";

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TABLE "card_pictures" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"briefing_image_id" integer,
  	"briefing_credit" varchar,
  	"briefing_show_from" timestamp(3) with time zone,
  	"briefing_show_until" timestamp(3) with time zone,
  	"marine_image_id" integer,
  	"marine_credit" varchar,
  	"marine_show_from" timestamp(3) with time zone,
  	"marine_show_until" timestamp(3) with time zone,
  	"outlook_image_id" integer,
  	"outlook_credit" varchar,
  	"outlook_show_from" timestamp(3) with time zone,
  	"outlook_show_until" timestamp(3) with time zone,
  	"climate_image_id" integer,
  	"climate_credit" varchar,
  	"climate_show_from" timestamp(3) with time zone,
  	"climate_show_until" timestamp(3) with time zone,
  	"week_image_id" integer,
  	"week_credit" varchar,
  	"week_show_from" timestamp(3) with time zone,
  	"week_show_until" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone,
  	"created_at" timestamp(3) with time zone
  );
  
  CREATE TABLE "_card_pictures_v" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"version_briefing_image_id" integer,
  	"version_briefing_credit" varchar,
  	"version_briefing_show_from" timestamp(3) with time zone,
  	"version_briefing_show_until" timestamp(3) with time zone,
  	"version_marine_image_id" integer,
  	"version_marine_credit" varchar,
  	"version_marine_show_from" timestamp(3) with time zone,
  	"version_marine_show_until" timestamp(3) with time zone,
  	"version_outlook_image_id" integer,
  	"version_outlook_credit" varchar,
  	"version_outlook_show_from" timestamp(3) with time zone,
  	"version_outlook_show_until" timestamp(3) with time zone,
  	"version_climate_image_id" integer,
  	"version_climate_credit" varchar,
  	"version_climate_show_from" timestamp(3) with time zone,
  	"version_climate_show_until" timestamp(3) with time zone,
  	"version_week_image_id" integer,
  	"version_week_credit" varchar,
  	"version_week_show_from" timestamp(3) with time zone,
  	"version_week_show_until" timestamp(3) with time zone,
  	"version_updated_at" timestamp(3) with time zone,
  	"version_created_at" timestamp(3) with time zone,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  ALTER TABLE "card_pictures" ADD CONSTRAINT "card_pictures_briefing_image_id_media_id_fk" FOREIGN KEY ("briefing_image_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "card_pictures" ADD CONSTRAINT "card_pictures_marine_image_id_media_id_fk" FOREIGN KEY ("marine_image_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "card_pictures" ADD CONSTRAINT "card_pictures_outlook_image_id_media_id_fk" FOREIGN KEY ("outlook_image_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "card_pictures" ADD CONSTRAINT "card_pictures_climate_image_id_media_id_fk" FOREIGN KEY ("climate_image_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "card_pictures" ADD CONSTRAINT "card_pictures_week_image_id_media_id_fk" FOREIGN KEY ("week_image_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_card_pictures_v" ADD CONSTRAINT "_card_pictures_v_version_briefing_image_id_media_id_fk" FOREIGN KEY ("version_briefing_image_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_card_pictures_v" ADD CONSTRAINT "_card_pictures_v_version_marine_image_id_media_id_fk" FOREIGN KEY ("version_marine_image_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_card_pictures_v" ADD CONSTRAINT "_card_pictures_v_version_outlook_image_id_media_id_fk" FOREIGN KEY ("version_outlook_image_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_card_pictures_v" ADD CONSTRAINT "_card_pictures_v_version_climate_image_id_media_id_fk" FOREIGN KEY ("version_climate_image_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_card_pictures_v" ADD CONSTRAINT "_card_pictures_v_version_week_image_id_media_id_fk" FOREIGN KEY ("version_week_image_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "card_pictures_briefing_briefing_image_idx" ON "card_pictures" USING btree ("briefing_image_id");
  CREATE INDEX "card_pictures_marine_marine_image_idx" ON "card_pictures" USING btree ("marine_image_id");
  CREATE INDEX "card_pictures_outlook_outlook_image_idx" ON "card_pictures" USING btree ("outlook_image_id");
  CREATE INDEX "card_pictures_climate_climate_image_idx" ON "card_pictures" USING btree ("climate_image_id");
  CREATE INDEX "card_pictures_week_week_image_idx" ON "card_pictures" USING btree ("week_image_id");
  CREATE INDEX "_card_pictures_v_version_briefing_version_briefing_image_idx" ON "_card_pictures_v" USING btree ("version_briefing_image_id");
  CREATE INDEX "_card_pictures_v_version_marine_version_marine_image_idx" ON "_card_pictures_v" USING btree ("version_marine_image_id");
  CREATE INDEX "_card_pictures_v_version_outlook_version_outlook_image_idx" ON "_card_pictures_v" USING btree ("version_outlook_image_id");
  CREATE INDEX "_card_pictures_v_version_climate_version_climate_image_idx" ON "_card_pictures_v" USING btree ("version_climate_image_id");
  CREATE INDEX "_card_pictures_v_version_week_version_week_image_idx" ON "_card_pictures_v" USING btree ("version_week_image_id");
  CREATE INDEX "_card_pictures_v_created_at_idx" ON "_card_pictures_v" USING btree ("created_at");
  CREATE INDEX "_card_pictures_v_updated_at_idx" ON "_card_pictures_v" USING btree ("updated_at");`);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "card_pictures" CASCADE;
  DROP TABLE "_card_pictures_v" CASCADE;`);
}
