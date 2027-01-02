// Relative import of the generated collections (not a tsconfig path alias):
// the alias reads as an undeclared package to Biome.

import { env } from "@/env";
import { newestNewsFirst } from "@/lib/news";
import { newestNoticesFirst } from "@/lib/notices";
import cmsNews from "../../.content-collections/gaa-news.json";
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
export type MarkdownNode =
  | string
  | { tag: string; props: Record<string, unknown>; children: MarkdownNode[] };

interface CmsArticle {
  cover: {
    src: string;
    alt: string;
    credit: string;
    width: number;
    height: number;
  } | null;
  markdown: MarkdownNode[];
  publishedAt?: string;
  slug: string;
  summary: string;
  title: string;
}

export type Article = (typeof allNews)[number] | CmsArticle;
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

const articles: readonly Article[] =
  env.GAA_SHOW_NEWS && env.GAA_CMS_URL && cmsNews !== null
    ? (cmsNews as CmsArticle[])
    : allNews;

export const getNews = (): Article[] => newestNewsFirst(articles);

export const getArticle = (slug: string): Article | undefined =>
  articles.find((article) => article.slug === slug);

export const getNotices = (): Notice[] => newestNoticesFirst(allNotices);
