import type { Route } from "next";
import Link from "next/link";
import { FormattedDate } from "@/components/formatted-date";
import type { Article } from "@/lib/content";

export function NewsDate({ date }: { readonly date?: string | undefined }) {
  return date ? <FormattedDate date={date} /> : <>Date not confirmed</>;
}

export function NewsList({
  articles,
  heading: Heading,
}: {
  readonly articles: readonly Article[];
  readonly heading: "h2" | "h3";
}) {
  if (articles.length === 0) {
    return (
      <p className="text-gaa-muted">There is no news on this website yet.</p>
    );
  }
  return (
    <ul className="divide-gaa-rule divide-y">
      {articles.map((article) => (
        <li
          className="grid gap-x-8 gap-y-2 py-6 first:pt-0 last:pb-0 sm:grid-cols-[11rem_1fr]"
          key={article.slug}
        >
          <p className="text-gaa-muted text-sm leading-7">
            <NewsDate date={article.publishedAt} />
          </p>
          <div>
            <Heading className="font-display text-xl leading-snug font-bold">
              <Link
                className="text-gaa-navy focus-visible:ring-ring rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2"
                href={`/news/${article.slug}` as Route}
              >
                {article.title}
              </Link>
            </Heading>
            <p className="text-gaa-muted mt-2 max-w-prose leading-relaxed">
              {article.summary}
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
}
