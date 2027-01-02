export const CMS_SNAPSHOT = ".content-collections/gaa-news-markdown.json";

/** Newest first. Articles without a known date come last, in title order. */
export function newestNewsFirst<
  T extends {
    readonly publishedAt?: string | undefined;
    readonly title: string;
  },
>(articles: readonly T[]): T[] {
  return [...articles].sort(
    (a, b) =>
      (b.publishedAt ?? "").localeCompare(a.publishedAt ?? "") ||
      a.title.localeCompare(b.title)
  );
}
