import type { MetadataRoute } from "next";
import { env } from "@/env";
import { getNews, getProjects } from "@/lib/content";
import { siteSections } from "@/lib/sections";
import { shown } from "@/lib/shown";
import { sitemapEntries } from "@/lib/sitemap";

// Written once when the site is built (static export).
export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  // Before the launch the build script also takes the empty file away.
  return env.GAA_LAUNCHED
    ? sitemapEntries(
        env.GAA_SITE_URL,
        siteSections(shown),
        getProjects(),
        shown.news ? getNews() : []
      )
    : [];
}
