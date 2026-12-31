import type { MigrateDownArgs, MigrateUpArgs } from "@payloadcms/db-postgres";
import { sql } from "@payloadcms/db-postgres";

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_desk_updates_pinuntil_tz" AS ENUM('America/Grenada');
  CREATE TYPE "public"."enum__desk_updates_v_version_pinuntil_tz" AS ENUM('America/Grenada');
  ALTER TABLE "desk_updates" ADD COLUMN "pin_until" timestamp(3) with time zone;
  ALTER TABLE "desk_updates" ADD COLUMN "pinuntil_tz" "enum_desk_updates_pinuntil_tz" DEFAULT 'America/Grenada';
  ALTER TABLE "_desk_updates_v" ADD COLUMN "version_pin_until" timestamp(3) with time zone;
  ALTER TABLE "_desk_updates_v" ADD COLUMN "version_pinuntil_tz" "enum__desk_updates_v_version_pinuntil_tz" DEFAULT 'America/Grenada';`);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "desk_updates" DROP COLUMN "pin_until";
  ALTER TABLE "desk_updates" DROP COLUMN "pinuntil_tz";
  ALTER TABLE "_desk_updates_v" DROP COLUMN "version_pin_until";
  ALTER TABLE "_desk_updates_v" DROP COLUMN "version_pinuntil_tz";
  DROP TYPE "public"."enum_desk_updates_pinuntil_tz";
  DROP TYPE "public"."enum__desk_updates_v_version_pinuntil_tz";`);
}
