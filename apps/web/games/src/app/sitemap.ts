import type { MetadataRoute } from "next";
import { env } from "@/env";

// Written once at build time (static export).
export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  return ["/", "/bingo"].map((path) => ({
    url: new URL(path, env.GAMES_SITE_URL).toString(),
  }));
}
