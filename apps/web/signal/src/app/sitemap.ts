import type { MetadataRoute } from "next";
import { getBriefs, getPublishedArticles } from "@/lib/content";
import { COLLECTIONS } from "@/lib/discovery";
import { env } from "@/lib/env";
import { buildSitemap } from "@/lib/sitemap";

// The site is a static export (output: "export"): written to out/sitemap.xml at build time.
export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  return buildSitemap(env.NEXT_PUBLIC_SITE_URL, {
    articles: getPublishedArticles(),
    briefDates: getBriefs().map((brief) => brief.date),
    collectionSlugs: COLLECTIONS.map((collection) => collection.slug),
  });
}
