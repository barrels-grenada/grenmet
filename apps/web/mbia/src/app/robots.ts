import { robotsRules } from "@barrelsgd/ui/lib/seo";
import type { MetadataRoute } from "next";
import { env } from "@/lib/env";

/**
 * The airport site is public and meant to be indexed. Only the container health
 * document and the runtime config are kept out of search.
 */
const PRIVATE_DISALLOW = ["/api/", "/runtime-env.js"];

// The site is a static export (output: "export"): written to out at build time.
export const dynamic = "force-static";

export default function robots(): MetadataRoute.Robots {
  return robotsRules({
    siteUrl: env.NEXT_PUBLIC_SITE_URL,
    disallow: PRIVATE_DISALLOW,
  });
}
