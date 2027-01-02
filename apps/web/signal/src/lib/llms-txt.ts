// llms.txt (llmstxt.org) for Grenada Signal: the sections, collections,
// published articles and daily editions the sitemap lists, with their titles.

import { llmsText } from "@barrelsgd/ui/lib/llms-txt";
import { absoluteUrl } from "@barrelsgd/ui/lib/seo";
import { SECTIONS } from "@/lib/nav";
import { IS_PREVIEW, PREVIEW_NOTICE } from "@/lib/preview";

/** Daily editions listed; older ones stay reachable from the archive page. */
export const LLMS_BRIEF_LIMIT = 30;

type ReviewStatus = "sample" | "editorial-preview" | "published";

/** The same label the reader page shows above a story that is not final. */
function reviewLabel(status: ReviewStatus | undefined): string | undefined {
  if (status === "editorial-preview") {
    return "Editorial preview";
  }
  return status === "sample"
    ? "Sample story (demonstration content)"
    : undefined;
}

export interface LlmsArticle {
  readonly dek: string;
  readonly publishedAt: string;
  readonly reviewStatus?: ReviewStatus;
  readonly section: string;
  readonly slug: string;
  readonly title: string;
}

export interface LlmsBrief {
  readonly date: string;
  readonly dek: string;
  readonly reviewStatus?: ReviewStatus;
  readonly title: string;
}

export interface LlmsCollection {
  readonly description: string;
  readonly slug: string;
  readonly title: string;
}

export function buildLlmsText(
  siteUrl: string,
  input: {
    readonly articles: readonly LlmsArticle[];
    readonly briefs: readonly LlmsBrief[];
    readonly collections: readonly LlmsCollection[];
  }
): string {
  return llmsText({
    name: "Grenada Signal",
    summary:
      "Clear signal through the noise: what happened, why it matters, who is affected, and what to do next. Grenada news, weather and verification in five minutes.",
    details: `${IS_PREVIEW ? `${PREVIEW_NOTICE} ` : ""}Grenada Signal is an editorial site made by Barrels Grenada (https://barrels.gd/). Articles are grouped by section; a short daily edition summarises the day.`,
    sections: [
      {
        heading: "Sections",
        links: SECTIONS.map((section) => ({
          title: section.label,
          url: absoluteUrl(siteUrl, `/${section.slug}`),
          description: section.description,
        })),
      },
      {
        heading: "Articles",
        links: input.articles.map((article) => ({
          title: article.title,
          url: absoluteUrl(siteUrl, `/${article.section}/${article.slug}`),
          description: [
            article.publishedAt,
            reviewLabel(article.reviewStatus),
            article.dek,
          ]
            .filter(Boolean)
            .join(". "),
        })),
        empty: "No articles are published yet.",
      },
      {
        heading: "Collections",
        links: input.collections.map((collection) => ({
          title: collection.title,
          url: absoluteUrl(siteUrl, `/collections/${collection.slug}`),
          description: collection.description,
        })),
      },
      {
        heading: "Daily editions",
        links: input.briefs.slice(0, LLMS_BRIEF_LIMIT).map((brief) => ({
          title: brief.title,
          url: absoluteUrl(siteUrl, `/today/${brief.date}`),
          description: [brief.date, reviewLabel(brief.reviewStatus), brief.dek]
            .filter(Boolean)
            .join(". "),
        })),
      },
      {
        heading: "Optional",
        links: [
          {
            title: "About Grenada Signal",
            url: absoluteUrl(siteUrl, "/about"),
          },
          {
            title: "Archive",
            url: absoluteUrl(siteUrl, "/archive"),
            description: "every published article by date.",
          },
          { title: "All daily editions", url: absoluteUrl(siteUrl, "/briefs") },
          { title: "Learn", url: absoluteUrl(siteUrl, "/learn") },
          { title: "Topics", url: absoluteUrl(siteUrl, "/topics") },
          { title: "Privacy", url: absoluteUrl(siteUrl, "/privacy") },
        ],
      },
    ],
  });
}
