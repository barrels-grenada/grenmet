import { absoluteUrl } from "@barrelsgd/ui/lib/seo";
import type { MetadataRoute } from "next";
import { env } from "@/env";
import { siteSections } from "@/lib/site-pages";

// Written once at build time (static export).
export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  const paths = siteSections.flatMap(({ pages }) =>
    pages.map(({ path }) => path)
  );
  return ["/", ...paths].map((path) => ({
    url: absoluteUrl(env.LEARN_SITE_URL, path),
  }));
}
