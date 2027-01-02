import type { MigrateDownArgs, MigrateUpArgs } from "@payloadcms/db-postgres";
import { sql } from "@payloadcms/db-postgres";

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_gaa_news_status" AS ENUM('draft', 'review', 'published');
  CREATE TYPE "public"."enum__gaa_news_v_version_status" AS ENUM('draft', 'review', 'published');
  CREATE TABLE "gaa_news" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"tenant_id" integer,
  	"title" varchar NOT NULL,
  	"summary" varchar NOT NULL,
  	"article_date" varchar,
  	"cover_id" integer,
  	"body" jsonb NOT NULL,
  	"slug" varchar NOT NULL,
  	"status" "enum_gaa_news_status" DEFAULT 'draft' NOT NULL,
  	"published_at" timestamp(3) with time zone,
  	"publish_at" timestamp(3) with time zone,
  	"unpublish_at" timestamp(3) with time zone,
  	"author_id" integer NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );

  CREATE TABLE "_gaa_news_v" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"parent_id" integer,
  	"version_tenant_id" integer,
  	"version_title" varchar NOT NULL,
  	"version_summary" varchar NOT NULL,
  	"version_article_date" varchar,
  	"version_cover_id" integer,
  	"version_body" jsonb NOT NULL,
  	"version_slug" varchar NOT NULL,
  	"version_status" "enum__gaa_news_v_version_status" DEFAULT 'draft' NOT NULL,
  	"version_published_at" timestamp(3) with time zone,
  	"version_publish_at" timestamp(3) with time zone,
  	"version_unpublish_at" timestamp(3) with time zone,
  	"version_author_id" integer NOT NULL,
  	"version_created_at" timestamp(3) with time zone,
  	"version_updated_at" timestamp(3) with time zone,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );

  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "gaa_news_id" integer;
  ALTER TABLE "gaa_news" ADD CONSTRAINT "gaa_news_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "gaa_news" ADD CONSTRAINT "gaa_news_cover_id_media_id_fk" FOREIGN KEY ("cover_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "gaa_news" ADD CONSTRAINT "gaa_news_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_gaa_news_v" ADD CONSTRAINT "_gaa_news_v_parent_id_gaa_news_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."gaa_news"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_gaa_news_v" ADD CONSTRAINT "_gaa_news_v_version_tenant_id_tenants_id_fk" FOREIGN KEY ("version_tenant_id") REFERENCES "public"."tenants"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_gaa_news_v" ADD CONSTRAINT "_gaa_news_v_version_cover_id_media_id_fk" FOREIGN KEY ("version_cover_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_gaa_news_v" ADD CONSTRAINT "_gaa_news_v_version_author_id_users_id_fk" FOREIGN KEY ("version_author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "gaa_news_tenant_idx" ON "gaa_news" USING btree ("tenant_id");
  CREATE INDEX "gaa_news_article_date_idx" ON "gaa_news" USING btree ("article_date");
  CREATE INDEX "gaa_news_cover_idx" ON "gaa_news" USING btree ("cover_id");
  CREATE UNIQUE INDEX "gaa_news_slug_idx" ON "gaa_news" USING btree ("slug");
  CREATE INDEX "gaa_news_status_idx" ON "gaa_news" USING btree ("status");
  CREATE INDEX "gaa_news_published_at_idx" ON "gaa_news" USING btree ("published_at");
  CREATE INDEX "gaa_news_author_idx" ON "gaa_news" USING btree ("author_id");
  CREATE INDEX "gaa_news_created_at_idx" ON "gaa_news" USING btree ("created_at");
  CREATE INDEX "gaa_news_updated_at_idx" ON "gaa_news" USING btree ("updated_at");
  CREATE INDEX "_gaa_news_v_parent_idx" ON "_gaa_news_v" USING btree ("parent_id");
  CREATE INDEX "_gaa_news_v_version_version_tenant_idx" ON "_gaa_news_v" USING btree ("version_tenant_id");
  CREATE INDEX "_gaa_news_v_version_version_article_date_idx" ON "_gaa_news_v" USING btree ("version_article_date");
  CREATE INDEX "_gaa_news_v_version_version_cover_idx" ON "_gaa_news_v" USING btree ("version_cover_id");
  CREATE INDEX "_gaa_news_v_version_version_slug_idx" ON "_gaa_news_v" USING btree ("version_slug");
  CREATE INDEX "_gaa_news_v_version_version_status_idx" ON "_gaa_news_v" USING btree ("version_status");
  CREATE INDEX "_gaa_news_v_version_version_published_at_idx" ON "_gaa_news_v" USING btree ("version_published_at");
  CREATE INDEX "_gaa_news_v_version_version_author_idx" ON "_gaa_news_v" USING btree ("version_author_id");
  CREATE INDEX "_gaa_news_v_version_version_created_at_idx" ON "_gaa_news_v" USING btree ("version_created_at");
  CREATE INDEX "_gaa_news_v_version_version_updated_at_idx" ON "_gaa_news_v" USING btree ("version_updated_at");
  CREATE INDEX "_gaa_news_v_created_at_idx" ON "_gaa_news_v" USING btree ("created_at");
  CREATE INDEX "_gaa_news_v_updated_at_idx" ON "_gaa_news_v" USING btree ("updated_at");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_gaa_news_fk" FOREIGN KEY ("gaa_news_id") REFERENCES "public"."gaa_news"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_gaa_news_id_idx" ON "payload_locked_documents_rels" USING btree ("gaa_news_id");`);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "gaa_news_id";
  DROP TABLE "_gaa_news_v";
  DROP TABLE "gaa_news";
  DROP TYPE "public"."enum_gaa_news_status";
  DROP TYPE "public"."enum__gaa_news_v_version_status";`);
}
