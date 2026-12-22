import { robotsRules } from "@barrelsgd/ui/lib/seo";
import type { MetadataRoute } from "next";
import { env } from "@/lib/env";
import { PRIVATE_DISALLOW } from "@/lib/sitemap";

// The site is a static export (output: "export"): written to out/robots.txt at build time.
export const dynamic = "force-static";

/**
 * Every page is `noindex` (layout.tsx), so crawling stays allowed for that to be
 * seen, and no sitemap is named.
 */
export default function robots(): MetadataRoute.Robots {
  const { rules } = robotsRules({
    siteUrl: env.NEXT_PUBLIC_SITE_URL,
    disallow: PRIVATE_DISALLOW,
  });
  return { rules };
}
