import type { MetadataRoute } from "next";
import { env } from "@/env";

// Written once when the site is built (static export).
export const dynamic = "force-static";

export default function robots(): MetadataRoute.Robots {
  // Crawling stays allowed before the launch: a search engine must open a page
  // to read its noindex.
  return {
    rules: { userAgent: "*", allow: "/" },
    ...(env.GAA_LAUNCHED ? { sitemap: `${env.GAA_SITE_URL}/sitemap.xml` } : {}),
  };
}
