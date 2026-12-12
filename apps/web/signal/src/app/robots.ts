import { robotsRules } from "@barrelsgd/ui/lib/seo";
import type { MetadataRoute } from "next";
import { env } from "@/lib/env";
import { PRIVATE_DISALLOW } from "@/lib/sitemap";

// The site is a static export (output: "export"): written to out/robots.txt at build time.
export const dynamic = "force-static";

export default function robots(): MetadataRoute.Robots {
  return robotsRules({
    siteUrl: env.NEXT_PUBLIC_SITE_URL,
    disallow: PRIVATE_DISALLOW,
  });
}
