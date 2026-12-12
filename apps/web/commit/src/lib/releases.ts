// Pure helpers for the release pages (`/releases/<file-name>`), fed with the
// published posts, newest first.

export const MONTH_LABELS = new Intl.DateTimeFormat("en-GB", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

export function releasePath(slug: string): string {
  return `/releases/${slug}`;
}

export function releaseParams<T extends { slug: string }>(
  posts: readonly T[]
): { slug: string }[] {
  return posts.map((post) => ({ slug: post.slug }));
}

/** Neighbours in a newest-first list: `newer` is before the post, `older` after. */
export function adjacentPosts<T extends { slug: string }>(
  posts: readonly T[],
  slug: string
): { newer?: T; older?: T } {
  const index = posts.findIndex((post) => post.slug === slug);
  if (index === -1) {
    return {};
  }
  return { newer: posts[index - 1], older: posts[index + 1] };
}

export interface MonthGroup<T> {
  label: string;
  month: string;
  posts: T[];
}

/** Groups a newest-first list by calendar month, keeping its order. */
export function groupByMonth<T extends { date: string }>(
  posts: readonly T[]
): MonthGroup<T>[] {
  const groups: MonthGroup<T>[] = [];
  for (const post of posts) {
    const month = post.date.slice(0, 7);
    const last = groups.at(-1);
    if (last?.month === month) {
      last.posts.push(post);
    } else {
      groups.push({
        month,
        label: MONTH_LABELS.format(new Date(`${month}-01T00:00:00Z`)),
        posts: [post],
      });
    }
  }
  return groups;
}

const TRAILING_SLASHES = /\/+$/u;

/** Sitemap entries: the home page, then every release page (newest first). */
export function sitemapEntries(
  siteUrl: string,
  posts: readonly { date: string; slug: string }[],
  apps: readonly string[] = []
): { lastModified?: string; url: string }[] {
  const base = siteUrl.replace(TRAILING_SLASHES, "");
  return [
    { url: base, lastModified: posts[0]?.date },
    { url: `${base}/changes`, lastModified: posts[0]?.date },
    ...apps.map((app) => ({
      url: `${base}/apps/${app}`,
      lastModified: posts[0]?.date,
    })),
    ...posts.map((post) => ({
      url: `${base}${releasePath(post.slug)}`,
      lastModified: post.date,
    })),
  ];
}
