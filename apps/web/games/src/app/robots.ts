import type { MetadataRoute } from "next";
import { env } from "@/env";

// Written once at build time (static export).
export const dynamic = "force-static";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/", disallow: "/bingo/control" },
    sitemap: new URL("/sitemap.xml", env.GAMES_SITE_URL).toString(),
  };
}
