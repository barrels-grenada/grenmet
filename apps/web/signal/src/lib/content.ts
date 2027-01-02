import { allArticles, allBriefs } from "content-collections";
import generated from "@/generated/cms.json";
import {
  bySection,
  findArticle,
  publishedArticles,
  sortBriefsDesc,
} from "./content-utils";

/** `sample` and `editorial-preview` are files awaiting review; the CMS's are published. */
export type ReviewStatus = "sample" | "editorial-preview" | "published";

/** Story text: compiled MDX from a file, or Markdown from the CMS. */
export interface StoryText {
  body: string;
  markdown?: string;
}

export interface Picture {
  alt: string;
  caption: string | null;
  credit: string | null;
  license?: { label: string; url: string };
  source?: string;
  src: string;
}

export interface Article extends StoryText {
  author: string;
  dek: string;
  draft: boolean;
  /** Set by the CMS, `null` for a story with none. Absent on a file story. */
  picture?: Picture | null;
  publishedAt: string;
  reviewStatus: ReviewStatus;
  section: string;
  slug: string;
  sources: { label: string; url: string }[];
  tags: string[];
  title: string;
}

export interface Brief extends StoryText {
  date: string;
  dek: string;
  presenter: string;
  reviewStatus: ReviewStatus;
  title: string;
}

// One source or the other, never both: an item taken down in the CMS must not
// come back from its file.
const cms = generated as unknown as {
  briefs: Brief[];
  source: "cms" | "files";
  stories: Article[];
};
const articles: Article[] = cms.source === "cms" ? cms.stories : allArticles;
const briefs: Brief[] = cms.source === "cms" ? cms.briefs : allBriefs;

export function getPublishedArticles(): Article[] {
  return publishedArticles(articles);
}

/** What the front of the site shows: everything but the invented samples. */
export function getCurrentArticles(): Article[] {
  return getPublishedArticles().filter(
    (article) => article.reviewStatus !== "sample"
  );
}

export function getArticlesBySection(section: string): Article[] {
  return bySection(getCurrentArticles(), section);
}

export function getArticle(section: string, slug: string): Article | undefined {
  return findArticle(articles, section, slug);
}

export function getBriefs(): Brief[] {
  return sortBriefsDesc(briefs);
}

export function getLatestBrief(): Brief | undefined {
  return getBriefs()[0];
}

export function getBrief(date: string): Brief | undefined {
  return briefs.find((brief) => brief.date === date);
}
