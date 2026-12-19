import type { AppSlug } from "@/lib/apps";
import { appLabel } from "@/lib/apps";
import type { ChangeEntry } from "@/lib/changes";
import { appPath, CHANGE_TYPE_LABELS } from "@/lib/changes";
import type { PostSummary } from "@/lib/posts";
import { releasePath } from "@/lib/releases";

const XML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

export function escapeXml(value: string): string {
  return value.replace(/[&<>"']/gu, (char) => XML_ESCAPES[char] ?? char);
}

/** RSS 2.0 document for the posts, which must already be published and sorted. */
export function renderFeed(
  siteUrl: string,
  posts: readonly PostSummary[]
): string {
  const items = posts.map((post) => {
    const link = `${siteUrl}${releasePath(post.slug)}`;
    // The guid stays the old anchor URL so readers do not show every post twice.
    const guid = `${siteUrl}/#${post.slug}`;
    const title = post.release ? `${post.release}: ${post.title}` : post.title;
    return [
      "<item>",
      `<title>${escapeXml(title)}</title>`,
      `<link>${escapeXml(link)}</link>`,
      `<guid isPermaLink="false">${escapeXml(guid)}</guid>`,
      `<pubDate>${new Date(`${post.date}T00:00:00Z`).toUTCString()}</pubDate>`,
      `<description>${escapeXml(post.summary)}</description>`,
      "</item>",
    ].join("");
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    "<channel>",
    "<title>Commit</title>",
    `<link>${escapeXml(siteUrl)}</link>`,
    "<description>How Barrels Grenada builds its platform, release by release.</description>",
    "<language>en</language>",
    `<atom:link href="${escapeXml(`${siteUrl}/feed.xml`)}" rel="self" type="application/rss+xml"/>`,
    ...items,
    "</channel>",
    "</rss>",
  ].join("\n");
}

/**
 * RSS 2.0 document for one app: one item per release that changed it, listing
 * that app's entries. `entries` are the app's entries, newest first; `posts`
 * are the published posts, newest first (they give each item its title).
 */
export function renderAppFeed(
  siteUrl: string,
  app: AppSlug,
  posts: readonly PostSummary[],
  entries: readonly ChangeEntry[]
): string {
  const label = appLabel(app);
  const items = posts.flatMap((post) => {
    const own = entries.filter((entry) => entry.slug === post.slug);
    if (own.length === 0) {
      return [];
    }
    const description = own
      .map((entry) => `${CHANGE_TYPE_LABELS[entry.type]}: ${entry.text}`)
      .join("\n");
    const title = post.release
      ? `${label} in ${post.release}: ${post.title}`
      : `${label}: ${post.title}`;
    return [
      [
        "<item>",
        `<title>${escapeXml(title)}</title>`,
        `<link>${escapeXml(`${siteUrl}${releasePath(post.slug)}`)}</link>`,
        `<guid isPermaLink="false">${escapeXml(`${siteUrl}/#${post.slug}-${app}`)}</guid>`,
        `<pubDate>${new Date(`${post.date}T00:00:00Z`).toUTCString()}</pubDate>`,
        `<description>${escapeXml(description)}</description>`,
        "</item>",
      ].join(""),
    ];
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    "<channel>",
    `<title>Commit: ${escapeXml(label)}</title>`,
    `<link>${escapeXml(`${siteUrl}${appPath(app)}`)}</link>`,
    `<description>${escapeXml(`What changed in ${label}, release by release.`)}</description>`,
    "<language>en</language>",
    `<atom:link href="${escapeXml(`${siteUrl}${appPath(app)}/feed.xml`)}" rel="self" type="application/rss+xml"/>`,
    ...items,
    "</channel>",
    "</rss>",
  ].join("\n");
}
