import type { MigrateDownArgs, MigrateUpArgs } from "@payloadcms/db-postgres";
import { sql } from "@payloadcms/db-postgres";

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_signal_stories_section" AS ENUM('weather-ready', 'check-d-ting', 'opportunity', 'news-community', 'culture-life', 'sport', 'grenada-world');
  CREATE TYPE "public"."enum_signal_stories_status" AS ENUM('draft', 'review', 'published');
  CREATE TYPE "public"."enum__signal_stories_v_version_section" AS ENUM('weather-ready', 'check-d-ting', 'opportunity', 'news-community', 'culture-life', 'sport', 'grenada-world');
  CREATE TYPE "public"."enum__signal_stories_v_version_status" AS ENUM('draft', 'review', 'published');
  CREATE TYPE "public"."enum_signal_briefs_status" AS ENUM('draft', 'review', 'published');
  CREATE TYPE "public"."enum__signal_briefs_v_version_status" AS ENUM('draft', 'review', 'published');
  CREATE TABLE "signal_stories_sources" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"label" varchar NOT NULL,
  	"url" varchar NOT NULL
  );
  
  CREATE TABLE "signal_stories" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"tenant_id" integer,
  	"title" varchar NOT NULL,
  	"dek" varchar NOT NULL,
  	"section" "enum_signal_stories_section" NOT NULL,
  	"byline" varchar NOT NULL,
  	"hero_image_id" integer,
  	"body" jsonb NOT NULL,
  	"slug" varchar NOT NULL,
  	"status" "enum_signal_stories_status" DEFAULT 'draft' NOT NULL,
  	"published_at" timestamp(3) with time zone,
  	"publish_at" timestamp(3) with time zone,
  	"unpublish_at" timestamp(3) with time zone,
  	"author_id" integer NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "signal_stories_texts" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"order" integer NOT NULL,
  	"parent_id" integer NOT NULL,
  	"path" varchar NOT NULL,
  	"text" varchar
  );
  
  CREATE TABLE "_signal_stories_v_version_sources" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" serial PRIMARY KEY NOT NULL,
  	"label" varchar NOT NULL,
  	"url" varchar NOT NULL,
  	"_uuid" varchar
  );
  
  CREATE TABLE "_signal_stories_v" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"parent_id" integer,
  	"version_tenant_id" integer,
  	"version_title" varchar NOT NULL,
  	"version_dek" varchar NOT NULL,
  	"version_section" "enum__signal_stories_v_version_section" NOT NULL,
  	"version_byline" varchar NOT NULL,
  	"version_hero_image_id" integer,
  	"version_body" jsonb NOT NULL,
  	"version_slug" varchar NOT NULL,
  	"version_status" "enum__signal_stories_v_version_status" DEFAULT 'draft' NOT NULL,
  	"version_published_at" timestamp(3) with time zone,
  	"version_publish_at" timestamp(3) with time zone,
  	"version_unpublish_at" timestamp(3) with time zone,
  	"version_author_id" integer NOT NULL,
  	"version_created_at" timestamp(3) with time zone,
  	"version_updated_at" timestamp(3) with time zone,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "_signal_stories_v_texts" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"order" integer NOT NULL,
  	"parent_id" integer NOT NULL,
  	"path" varchar NOT NULL,
  	"text" varchar
  );
  
  CREATE TABLE "signal_briefs" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"tenant_id" integer,
  	"title" varchar NOT NULL,
  	"dek" varchar NOT NULL,
  	"date" timestamp(3) with time zone NOT NULL,
  	"presenter" varchar NOT NULL,
  	"body" jsonb NOT NULL,
  	"slug" varchar NOT NULL,
  	"status" "enum_signal_briefs_status" DEFAULT 'draft' NOT NULL,
  	"published_at" timestamp(3) with time zone,
  	"publish_at" timestamp(3) with time zone,
  	"unpublish_at" timestamp(3) with time zone,
  	"author_id" integer NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "_signal_briefs_v" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"parent_id" integer,
  	"version_tenant_id" integer,
  	"version_title" varchar NOT NULL,
  	"version_dek" varchar NOT NULL,
  	"version_date" timestamp(3) with time zone NOT NULL,
  	"version_presenter" varchar NOT NULL,
  	"version_body" jsonb NOT NULL,
  	"version_slug" varchar NOT NULL,
  	"version_status" "enum__signal_briefs_v_version_status" DEFAULT 'draft' NOT NULL,
  	"version_published_at" timestamp(3) with time zone,
  	"version_publish_at" timestamp(3) with time zone,
  	"version_unpublish_at" timestamp(3) with time zone,
  	"version_author_id" integer NOT NULL,
  	"version_created_at" timestamp(3) with time zone,
  	"version_updated_at" timestamp(3) with time zone,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "tenants" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"name" varchar NOT NULL,
  	"slug" varchar NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "users_tenants" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"tenant_id" integer NOT NULL
  );
  
  ALTER TABLE "media" ADD COLUMN "tenant_id" integer;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "signal_stories_id" integer;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "signal_briefs_id" integer;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "tenants_id" integer;
  ALTER TABLE "signal_stories_sources" ADD CONSTRAINT "signal_stories_sources_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."signal_stories"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "signal_stories" ADD CONSTRAINT "signal_stories_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "signal_stories" ADD CONSTRAINT "signal_stories_hero_image_id_media_id_fk" FOREIGN KEY ("hero_image_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "signal_stories" ADD CONSTRAINT "signal_stories_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "signal_stories_texts" ADD CONSTRAINT "signal_stories_texts_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."signal_stories"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "_signal_stories_v_version_sources" ADD CONSTRAINT "_signal_stories_v_version_sources_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."_signal_stories_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "_signal_stories_v" ADD CONSTRAINT "_signal_stories_v_parent_id_signal_stories_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."signal_stories"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_signal_stories_v" ADD CONSTRAINT "_signal_stories_v_version_tenant_id_tenants_id_fk" FOREIGN KEY ("version_tenant_id") REFERENCES "public"."tenants"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_signal_stories_v" ADD CONSTRAINT "_signal_stories_v_version_hero_image_id_media_id_fk" FOREIGN KEY ("version_hero_image_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_signal_stories_v" ADD CONSTRAINT "_signal_stories_v_version_author_id_users_id_fk" FOREIGN KEY ("version_author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_signal_stories_v_texts" ADD CONSTRAINT "_signal_stories_v_texts_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."_signal_stories_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "signal_briefs" ADD CONSTRAINT "signal_briefs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "signal_briefs" ADD CONSTRAINT "signal_briefs_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_signal_briefs_v" ADD CONSTRAINT "_signal_briefs_v_parent_id_signal_briefs_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."signal_briefs"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_signal_briefs_v" ADD CONSTRAINT "_signal_briefs_v_version_tenant_id_tenants_id_fk" FOREIGN KEY ("version_tenant_id") REFERENCES "public"."tenants"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_signal_briefs_v" ADD CONSTRAINT "_signal_briefs_v_version_author_id_users_id_fk" FOREIGN KEY ("version_author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "users_tenants" ADD CONSTRAINT "users_tenants_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "users_tenants" ADD CONSTRAINT "users_tenants_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "signal_stories_sources_order_idx" ON "signal_stories_sources" USING btree ("_order");
  CREATE INDEX "signal_stories_sources_parent_id_idx" ON "signal_stories_sources" USING btree ("_parent_id");
  CREATE INDEX "signal_stories_tenant_idx" ON "signal_stories" USING btree ("tenant_id");
  CREATE INDEX "signal_stories_section_idx" ON "signal_stories" USING btree ("section");
  CREATE INDEX "signal_stories_hero_image_idx" ON "signal_stories" USING btree ("hero_image_id");
  CREATE UNIQUE INDEX "signal_stories_slug_idx" ON "signal_stories" USING btree ("slug");
  CREATE INDEX "signal_stories_status_idx" ON "signal_stories" USING btree ("status");
  CREATE INDEX "signal_stories_published_at_idx" ON "signal_stories" USING btree ("published_at");
  CREATE INDEX "signal_stories_author_idx" ON "signal_stories" USING btree ("author_id");
  CREATE INDEX "signal_stories_created_at_idx" ON "signal_stories" USING btree ("created_at");
  CREATE INDEX "signal_stories_updated_at_idx" ON "signal_stories" USING btree ("updated_at");
  CREATE INDEX "signal_stories_texts_order_parent" ON "signal_stories_texts" USING btree ("order","parent_id");
  CREATE INDEX "_signal_stories_v_version_sources_order_idx" ON "_signal_stories_v_version_sources" USING btree ("_order");
  CREATE INDEX "_signal_stories_v_version_sources_parent_id_idx" ON "_signal_stories_v_version_sources" USING btree ("_parent_id");
  CREATE INDEX "_signal_stories_v_parent_idx" ON "_signal_stories_v" USING btree ("parent_id");
  CREATE INDEX "_signal_stories_v_version_version_tenant_idx" ON "_signal_stories_v" USING btree ("version_tenant_id");
  CREATE INDEX "_signal_stories_v_version_version_section_idx" ON "_signal_stories_v" USING btree ("version_section");
  CREATE INDEX "_signal_stories_v_version_version_hero_image_idx" ON "_signal_stories_v" USING btree ("version_hero_image_id");
  CREATE INDEX "_signal_stories_v_version_version_slug_idx" ON "_signal_stories_v" USING btree ("version_slug");
  CREATE INDEX "_signal_stories_v_version_version_status_idx" ON "_signal_stories_v" USING btree ("version_status");
  CREATE INDEX "_signal_stories_v_version_version_published_at_idx" ON "_signal_stories_v" USING btree ("version_published_at");
  CREATE INDEX "_signal_stories_v_version_version_author_idx" ON "_signal_stories_v" USING btree ("version_author_id");
  CREATE INDEX "_signal_stories_v_version_version_created_at_idx" ON "_signal_stories_v" USING btree ("version_created_at");
  CREATE INDEX "_signal_stories_v_version_version_updated_at_idx" ON "_signal_stories_v" USING btree ("version_updated_at");
  CREATE INDEX "_signal_stories_v_created_at_idx" ON "_signal_stories_v" USING btree ("created_at");
  CREATE INDEX "_signal_stories_v_updated_at_idx" ON "_signal_stories_v" USING btree ("updated_at");
  CREATE INDEX "_signal_stories_v_texts_order_parent" ON "_signal_stories_v_texts" USING btree ("order","parent_id");
  CREATE INDEX "signal_briefs_tenant_idx" ON "signal_briefs" USING btree ("tenant_id");
  CREATE INDEX "signal_briefs_date_idx" ON "signal_briefs" USING btree ("date");
  CREATE UNIQUE INDEX "signal_briefs_slug_idx" ON "signal_briefs" USING btree ("slug");
  CREATE INDEX "signal_briefs_status_idx" ON "signal_briefs" USING btree ("status");
  CREATE INDEX "signal_briefs_published_at_idx" ON "signal_briefs" USING btree ("published_at");
  CREATE INDEX "signal_briefs_author_idx" ON "signal_briefs" USING btree ("author_id");
  CREATE INDEX "signal_briefs_created_at_idx" ON "signal_briefs" USING btree ("created_at");
  CREATE INDEX "signal_briefs_updated_at_idx" ON "signal_briefs" USING btree ("updated_at");
  CREATE INDEX "_signal_briefs_v_parent_idx" ON "_signal_briefs_v" USING btree ("parent_id");
  CREATE INDEX "_signal_briefs_v_version_version_tenant_idx" ON "_signal_briefs_v" USING btree ("version_tenant_id");
  CREATE INDEX "_signal_briefs_v_version_version_date_idx" ON "_signal_briefs_v" USING btree ("version_date");
  CREATE INDEX "_signal_briefs_v_version_version_slug_idx" ON "_signal_briefs_v" USING btree ("version_slug");
  CREATE INDEX "_signal_briefs_v_version_version_status_idx" ON "_signal_briefs_v" USING btree ("version_status");
  CREATE INDEX "_signal_briefs_v_version_version_published_at_idx" ON "_signal_briefs_v" USING btree ("version_published_at");
  CREATE INDEX "_signal_briefs_v_version_version_author_idx" ON "_signal_briefs_v" USING btree ("version_author_id");
  CREATE INDEX "_signal_briefs_v_version_version_created_at_idx" ON "_signal_briefs_v" USING btree ("version_created_at");
  CREATE INDEX "_signal_briefs_v_version_version_updated_at_idx" ON "_signal_briefs_v" USING btree ("version_updated_at");
  CREATE INDEX "_signal_briefs_v_created_at_idx" ON "_signal_briefs_v" USING btree ("created_at");
  CREATE INDEX "_signal_briefs_v_updated_at_idx" ON "_signal_briefs_v" USING btree ("updated_at");
  CREATE UNIQUE INDEX "tenants_slug_idx" ON "tenants" USING btree ("slug");
  CREATE INDEX "tenants_updated_at_idx" ON "tenants" USING btree ("updated_at");
  CREATE INDEX "tenants_created_at_idx" ON "tenants" USING btree ("created_at");
  CREATE INDEX "users_tenants_order_idx" ON "users_tenants" USING btree ("_order");
  CREATE INDEX "users_tenants_parent_id_idx" ON "users_tenants" USING btree ("_parent_id");
  CREATE INDEX "users_tenants_tenant_idx" ON "users_tenants" USING btree ("tenant_id");
  ALTER TABLE "media" ADD CONSTRAINT "media_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_signal_stories_fk" FOREIGN KEY ("signal_stories_id") REFERENCES "public"."signal_stories"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_signal_briefs_fk" FOREIGN KEY ("signal_briefs_id") REFERENCES "public"."signal_briefs"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_tenants_fk" FOREIGN KEY ("tenants_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "media_tenant_idx" ON "media" USING btree ("tenant_id");
  CREATE INDEX "payload_locked_documents_rels_signal_stories_id_idx" ON "payload_locked_documents_rels" USING btree ("signal_stories_id");
  CREATE INDEX "payload_locked_documents_rels_signal_briefs_id_idx" ON "payload_locked_documents_rels" USING btree ("signal_briefs_id");
  CREATE INDEX "payload_locked_documents_rels_tenants_id_idx" ON "payload_locked_documents_rels" USING btree ("tenants_id");
  INSERT INTO "tenants" ("name", "slug") VALUES ('Grenada Meteorological Service', 'gms'), ('Grenada Signal', 'signal');
  -- Every file so far is the weather service's.
  UPDATE "media" SET "tenant_id" = (SELECT "id" FROM "tenants" WHERE "slug" = 'gms');
  -- Every account so far too, so that their names still show to each other
  -- before they next sign in. A sign-in sets an account's publications again.
  INSERT INTO "users_tenants" ("_order", "_parent_id", "id", "tenant_id")
  SELECT 1, "users"."id", gen_random_uuid()::text, "tenants"."id"
  FROM "users", "tenants" WHERE "tenants"."slug" = 'gms';`);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "signal_stories_sources" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "signal_stories" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "signal_stories_texts" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_signal_stories_v_version_sources" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_signal_stories_v" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_signal_stories_v_texts" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "signal_briefs" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_signal_briefs_v" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "tenants" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "users_tenants" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "signal_stories_sources" CASCADE;
  DROP TABLE "signal_stories" CASCADE;
  DROP TABLE "signal_stories_texts" CASCADE;
  DROP TABLE "_signal_stories_v_version_sources" CASCADE;
  DROP TABLE "_signal_stories_v" CASCADE;
  DROP TABLE "_signal_stories_v_texts" CASCADE;
  DROP TABLE "signal_briefs" CASCADE;
  DROP TABLE "_signal_briefs_v" CASCADE;
  DROP TABLE "tenants" CASCADE;
  DROP TABLE "users_tenants" CASCADE;
  ALTER TABLE "media" DROP CONSTRAINT IF EXISTS "media_tenant_id_tenants_id_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_signal_stories_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_signal_briefs_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_tenants_fk";
  
  DROP INDEX "media_tenant_idx";
  DROP INDEX "payload_locked_documents_rels_signal_stories_id_idx";
  DROP INDEX "payload_locked_documents_rels_signal_briefs_id_idx";
  DROP INDEX "payload_locked_documents_rels_tenants_id_idx";
  ALTER TABLE "media" DROP COLUMN "tenant_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "signal_stories_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "signal_briefs_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "tenants_id";
  DROP TYPE "public"."enum_signal_stories_section";
  DROP TYPE "public"."enum_signal_stories_status";
  DROP TYPE "public"."enum__signal_stories_v_version_section";
  DROP TYPE "public"."enum__signal_stories_v_version_status";
  DROP TYPE "public"."enum_signal_briefs_status";
  DROP TYPE "public"."enum__signal_briefs_v_version_status";`);
}
