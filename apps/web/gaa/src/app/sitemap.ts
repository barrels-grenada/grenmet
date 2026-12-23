import type { MetadataRoute } from "next";
import { env } from "@/env";
import { getNews, getProjects } from "@/lib/content";
import { sitemapEntries } from "@/lib/sitemap";

// Written once when the site is built (static export).
export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  return sitemapEntries(env.GAA_SITE_URL, getProjects(), getNews());
}
