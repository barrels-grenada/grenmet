import type { MetadataRoute } from "next";
import { getAllPages } from "@/lib/content";
import { env } from "@/lib/env";
import { buildSitemap } from "@/lib/sitemap-utils";

// The site is a static export (output: "export"): written to out at build time.
export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  return buildSitemap(getAllPages(), env.NEXT_PUBLIC_SITE_URL);
}
