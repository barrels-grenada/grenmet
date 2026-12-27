// Relative import of the generated collections (not a tsconfig path alias):
// the alias reads as an undeclared package to Biome.

import { newestNewsFirst } from "@/lib/news";
import { newestNoticesFirst } from "@/lib/notices";
import {
  allAirports,
  allNews,
  allNotices,
  allPages,
  allProjects,
} from "../../.content-collections/generated";

export type Page = (typeof allPages)[number];
export type Airport = (typeof allAirports)[number];
export type Project = (typeof allProjects)[number];
export type Article = (typeof allNews)[number];
export type Notice = (typeof allNotices)[number];

const byOrder = (a: { order: number }, b: { order: number }) =>
  a.order - b.order;

export type PageSlug =
  | "about"
  | "accessibility"
  | "careers"
  | "leadership"
  | "privacy";

/** A page the site cannot do without: a missing file stops the build. */
export function getPage(slug: PageSlug): Page {
  const page = allPages.find((candidate) => candidate.slug === slug);
  if (!page) {
    throw new Error(`content/pages/${slug}.mdx is missing`);
  }
  return page;
}

export const getAirports = (): Airport[] => [...allAirports].sort(byOrder);

export const getProjects = (): Project[] => [...allProjects].sort(byOrder);

export const getProject = (slug: string): Project | undefined =>
  allProjects.find((project) => project.slug === slug);

export const getNews = (): Article[] => newestNewsFirst(allNews);

export const getArticle = (slug: string): Article | undefined =>
  allNews.find((article) => article.slug === slug);

export const getNotices = (): Notice[] => newestNoticesFirst(allNotices);
