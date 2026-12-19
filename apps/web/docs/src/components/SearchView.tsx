import type { Route } from "next";
import Link from "next/link";

import { DocsSearchForm } from "@/components/DocsSearchForm";
import type { DocPage } from "@/lib/page-search";
import { MAX_QUERY_LENGTH, searchPages } from "@/lib/page-search";

/**
 * The search results for `query`. Plain markup with no hooks, so it renders on
 * the server (the static export) and in the browser once the query is known.
 */
export function SearchView({
  pages,
  query,
}: {
  pages: readonly DocPage[];
  query: string;
}) {
  const trimmed = query.trim().slice(0, MAX_QUERY_LENGTH);
  const results = trimmed ? searchPages(pages, trimmed) : [];

  return (
    <>
      <DocsSearchForm defaultValue={trimmed} />
      {trimmed === "" && (
        <p className="text-base text-zinc-600 dark:text-zinc-400">
          Type a word, such as “documentation”, to find a page.
        </p>
      )}
      {trimmed !== "" && results.length === 0 && (
        <p
          className="rounded-md border border-zinc-300 p-4 text-base text-zinc-700 dark:text-zinc-300"
          role="status"
        >
          No pages match “{trimmed}”. Try a shorter word, or go to the{" "}
          <Link className="underline" href={"/" as Route}>
            documentation home
          </Link>
          .
        </p>
      )}
      {results.length > 0 && (
        <ul className="space-y-3">
          {results.map((page) => (
            <li
              className="rounded-md border border-zinc-200 p-4 dark:border-zinc-800"
              key={page.path}
            >
              <Link
                className="text-base font-semibold text-zinc-900 underline dark:text-white"
                href={page.path as Route}
              >
                {page.title}
              </Link>
              {page.description && (
                <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                  {page.description}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
