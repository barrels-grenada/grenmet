import type { MetadataRoute } from "next";

// The site is a static export (output: "export"): written to out/sitemap.xml at build time.
export const dynamic = "force-static";

/**
 * Empty while the site is a preview that asks not to be indexed. To list the
 * pages again, return `buildSitemap` from `@/lib/sitemap`.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  return [];
}
