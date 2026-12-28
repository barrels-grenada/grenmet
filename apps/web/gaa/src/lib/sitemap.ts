import type { MetadataRoute } from "next";
import type { NavItem } from "@/lib/sections";

interface Entry {
  readonly slug: string;
}

/** Every page a search engine may list. */
export function sitemapEntries(
  origin: string,
  sections: readonly NavItem[],
  projects: readonly Entry[],
  news: readonly (Entry & { readonly publishedAt?: string | undefined })[]
): MetadataRoute.Sitemap {
  const url = (path: string) => `${origin}${path}`;
  return [
    { url: url("/") },
    ...sections.map((item) => ({ url: url(item.href) })),
    ...projects.map((project) => ({ url: url(`/projects/${project.slug}`) })),
    ...news.map((article) => ({
      url: url(`/news/${article.slug}`),
      ...(article.publishedAt ? { lastModified: article.publishedAt } : {}),
    })),
    { url: url("/accessibility") },
    { url: url("/privacy") },
  ];
}
