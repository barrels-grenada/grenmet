import type { Payload } from "payload";
import { bodyToMarkdown } from "./lexical";
import { publishedWhere } from "./publication-window";
import { feedRead } from "./reader-fields";
import { SIGNAL_PAGE_SIZE } from "./signal-feed";

export async function findGaaNews(payload: Payload, page = 1) {
  const result = await payload.find({
    collection: "gaa-news",
    ...feedRead(),
    depth: 1,
    limit: SIGNAL_PAGE_SIZE,
    page,
    sort: ["-articleDate", "id"],
    where: { and: publishedWhere(new Date()) },
  });
  return {
    items: result.docs.map(
      ({ slug, title, summary, body, articleDate, cover }) => ({
        slug,
        title,
        summary,
        content: bodyToMarkdown(body),
        publishedAt: articleDate || null,
        cover:
          cover && typeof cover === "object" && cover.url && cover.credit
            ? { url: cover.url, alt: cover.alt, credit: cover.credit }
            : null,
      })
    ),
    nextPage: result.nextPage ?? null,
  };
}
