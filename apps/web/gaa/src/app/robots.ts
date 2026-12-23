import type { MetadataRoute } from "next";
import { env } from "@/env";

// Written once when the site is built (static export).
export const dynamic = "force-static";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/" },
    sitemap: `${env.GAA_SITE_URL}/sitemap.xml`,
  };
}
