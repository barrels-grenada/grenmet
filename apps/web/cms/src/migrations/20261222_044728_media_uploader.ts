import type { MigrateDownArgs, MigrateUpArgs } from "@payloadcms/db-postgres";
import { sql } from "@payloadcms/db-postgres";

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_card_pictures_briefing_showfrom_tz" AS ENUM('America/Grenada');
  CREATE TYPE "public"."enum_card_pictures_briefing_showuntil_tz" AS ENUM('America/Grenada');
  CREATE TYPE "public"."enum_card_pictures_marine_showfrom_tz" AS ENUM('America/Grenada');
  CREATE TYPE "public"."enum_card_pictures_marine_showuntil_tz" AS ENUM('America/Grenada');
  CREATE TYPE "public"."enum_card_pictures_outlook_showfrom_tz" AS ENUM('America/Grenada');
  CREATE TYPE "public"."enum_card_pictures_outlook_showuntil_tz" AS ENUM('America/Grenada');
  CREATE TYPE "public"."enum_card_pictures_climate_showfrom_tz" AS ENUM('America/Grenada');
  CREATE TYPE "public"."enum_card_pictures_climate_showuntil_tz" AS ENUM('America/Grenada');
  CREATE TYPE "public"."enum_card_pictures_week_showfrom_tz" AS ENUM('America/Grenada');
  CREATE TYPE "public"."enum_card_pictures_week_showuntil_tz" AS ENUM('America/Grenada');
  CREATE TYPE "public"."enum__card_pictures_v_version_briefing_showfrom_tz" AS ENUM('America/Grenada');
  CREATE TYPE "public"."enum__card_pictures_v_version_briefing_showuntil_tz" AS ENUM('America/Grenada');
  CREATE TYPE "public"."enum__card_pictures_v_version_marine_showfrom_tz" AS ENUM('America/Grenada');
  CREATE TYPE "public"."enum__card_pictures_v_version_marine_showuntil_tz" AS ENUM('America/Grenada');
  CREATE TYPE "public"."enum__card_pictures_v_version_outlook_showfrom_tz" AS ENUM('America/Grenada');
  CREATE TYPE "public"."enum__card_pictures_v_version_outlook_showuntil_tz" AS ENUM('America/Grenada');
  CREATE TYPE "public"."enum__card_pictures_v_version_climate_showfrom_tz" AS ENUM('America/Grenada');
  CREATE TYPE "public"."enum__card_pictures_v_version_climate_showuntil_tz" AS ENUM('America/Grenada');
  CREATE TYPE "public"."enum__card_pictures_v_version_week_showfrom_tz" AS ENUM('America/Grenada');
  CREATE TYPE "public"."enum__card_pictures_v_version_week_showuntil_tz" AS ENUM('America/Grenada');
  ALTER TABLE "media" ADD COLUMN "uploaded_by_id" integer;
  ALTER TABLE "card_pictures" ADD COLUMN "briefing_showfrom_tz" "enum_card_pictures_briefing_showfrom_tz" DEFAULT 'America/Grenada';
  ALTER TABLE "card_pictures" ADD COLUMN "briefing_showuntil_tz" "enum_card_pictures_briefing_showuntil_tz" DEFAULT 'America/Grenada';
  ALTER TABLE "card_pictures" ADD COLUMN "marine_showfrom_tz" "enum_card_pictures_marine_showfrom_tz" DEFAULT 'America/Grenada';
  ALTER TABLE "card_pictures" ADD COLUMN "marine_showuntil_tz" "enum_card_pictures_marine_showuntil_tz" DEFAULT 'America/Grenada';
  ALTER TABLE "card_pictures" ADD COLUMN "outlook_showfrom_tz" "enum_card_pictures_outlook_showfrom_tz" DEFAULT 'America/Grenada';
  ALTER TABLE "card_pictures" ADD COLUMN "outlook_showuntil_tz" "enum_card_pictures_outlook_showuntil_tz" DEFAULT 'America/Grenada';
  ALTER TABLE "card_pictures" ADD COLUMN "climate_showfrom_tz" "enum_card_pictures_climate_showfrom_tz" DEFAULT 'America/Grenada';
  ALTER TABLE "card_pictures" ADD COLUMN "climate_showuntil_tz" "enum_card_pictures_climate_showuntil_tz" DEFAULT 'America/Grenada';
  ALTER TABLE "card_pictures" ADD COLUMN "week_showfrom_tz" "enum_card_pictures_week_showfrom_tz" DEFAULT 'America/Grenada';
  ALTER TABLE "card_pictures" ADD COLUMN "week_showuntil_tz" "enum_card_pictures_week_showuntil_tz" DEFAULT 'America/Grenada';
  ALTER TABLE "_card_pictures_v" ADD COLUMN "version_briefing_showfrom_tz" "enum__card_pictures_v_version_briefing_showfrom_tz" DEFAULT 'America/Grenada';
  ALTER TABLE "_card_pictures_v" ADD COLUMN "version_briefing_showuntil_tz" "enum__card_pictures_v_version_briefing_showuntil_tz" DEFAULT 'America/Grenada';
  ALTER TABLE "_card_pictures_v" ADD COLUMN "version_marine_showfrom_tz" "enum__card_pictures_v_version_marine_showfrom_tz" DEFAULT 'America/Grenada';
  ALTER TABLE "_card_pictures_v" ADD COLUMN "version_marine_showuntil_tz" "enum__card_pictures_v_version_marine_showuntil_tz" DEFAULT 'America/Grenada';
  ALTER TABLE "_card_pictures_v" ADD COLUMN "version_outlook_showfrom_tz" "enum__card_pictures_v_version_outlook_showfrom_tz" DEFAULT 'America/Grenada';
  ALTER TABLE "_card_pictures_v" ADD COLUMN "version_outlook_showuntil_tz" "enum__card_pictures_v_version_outlook_showuntil_tz" DEFAULT 'America/Grenada';
  ALTER TABLE "_card_pictures_v" ADD COLUMN "version_climate_showfrom_tz" "enum__card_pictures_v_version_climate_showfrom_tz" DEFAULT 'America/Grenada';
  ALTER TABLE "_card_pictures_v" ADD COLUMN "version_climate_showuntil_tz" "enum__card_pictures_v_version_climate_showuntil_tz" DEFAULT 'America/Grenada';
  ALTER TABLE "_card_pictures_v" ADD COLUMN "version_week_showfrom_tz" "enum__card_pictures_v_version_week_showfrom_tz" DEFAULT 'America/Grenada';
  ALTER TABLE "_card_pictures_v" ADD COLUMN "version_week_showuntil_tz" "enum__card_pictures_v_version_week_showuntil_tz" DEFAULT 'America/Grenada';
  ALTER TABLE "media" ADD CONSTRAINT "media_uploaded_by_id_users_id_fk" FOREIGN KEY ("uploaded_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "media_uploaded_by_idx" ON "media" USING btree ("uploaded_by_id");`);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "media" DROP CONSTRAINT "media_uploaded_by_id_users_id_fk";
  
  DROP INDEX "media_uploaded_by_idx";
  ALTER TABLE "media" DROP COLUMN "uploaded_by_id";
  ALTER TABLE "card_pictures" DROP COLUMN "briefing_showfrom_tz";
  ALTER TABLE "card_pictures" DROP COLUMN "briefing_showuntil_tz";
  ALTER TABLE "card_pictures" DROP COLUMN "marine_showfrom_tz";
  ALTER TABLE "card_pictures" DROP COLUMN "marine_showuntil_tz";
  ALTER TABLE "card_pictures" DROP COLUMN "outlook_showfrom_tz";
  ALTER TABLE "card_pictures" DROP COLUMN "outlook_showuntil_tz";
  ALTER TABLE "card_pictures" DROP COLUMN "climate_showfrom_tz";
  ALTER TABLE "card_pictures" DROP COLUMN "climate_showuntil_tz";
  ALTER TABLE "card_pictures" DROP COLUMN "week_showfrom_tz";
  ALTER TABLE "card_pictures" DROP COLUMN "week_showuntil_tz";
  ALTER TABLE "_card_pictures_v" DROP COLUMN "version_briefing_showfrom_tz";
  ALTER TABLE "_card_pictures_v" DROP COLUMN "version_briefing_showuntil_tz";
  ALTER TABLE "_card_pictures_v" DROP COLUMN "version_marine_showfrom_tz";
  ALTER TABLE "_card_pictures_v" DROP COLUMN "version_marine_showuntil_tz";
  ALTER TABLE "_card_pictures_v" DROP COLUMN "version_outlook_showfrom_tz";
  ALTER TABLE "_card_pictures_v" DROP COLUMN "version_outlook_showuntil_tz";
  ALTER TABLE "_card_pictures_v" DROP COLUMN "version_climate_showfrom_tz";
  ALTER TABLE "_card_pictures_v" DROP COLUMN "version_climate_showuntil_tz";
  ALTER TABLE "_card_pictures_v" DROP COLUMN "version_week_showfrom_tz";
  ALTER TABLE "_card_pictures_v" DROP COLUMN "version_week_showuntil_tz";
  DROP TYPE "public"."enum_card_pictures_briefing_showfrom_tz";
  DROP TYPE "public"."enum_card_pictures_briefing_showuntil_tz";
  DROP TYPE "public"."enum_card_pictures_marine_showfrom_tz";
  DROP TYPE "public"."enum_card_pictures_marine_showuntil_tz";
  DROP TYPE "public"."enum_card_pictures_outlook_showfrom_tz";
  DROP TYPE "public"."enum_card_pictures_outlook_showuntil_tz";
  DROP TYPE "public"."enum_card_pictures_climate_showfrom_tz";
  DROP TYPE "public"."enum_card_pictures_climate_showuntil_tz";
  DROP TYPE "public"."enum_card_pictures_week_showfrom_tz";
  DROP TYPE "public"."enum_card_pictures_week_showuntil_tz";
  DROP TYPE "public"."enum__card_pictures_v_version_briefing_showfrom_tz";
  DROP TYPE "public"."enum__card_pictures_v_version_briefing_showuntil_tz";
  DROP TYPE "public"."enum__card_pictures_v_version_marine_showfrom_tz";
  DROP TYPE "public"."enum__card_pictures_v_version_marine_showuntil_tz";
  DROP TYPE "public"."enum__card_pictures_v_version_outlook_showfrom_tz";
  DROP TYPE "public"."enum__card_pictures_v_version_outlook_showuntil_tz";
  DROP TYPE "public"."enum__card_pictures_v_version_climate_showfrom_tz";
  DROP TYPE "public"."enum__card_pictures_v_version_climate_showuntil_tz";
  DROP TYPE "public"."enum__card_pictures_v_version_week_showfrom_tz";
  DROP TYPE "public"."enum__card_pictures_v_version_week_showuntil_tz";`);
}
