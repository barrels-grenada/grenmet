import { allHurricanepages } from "content-collections";
import type { Metadata } from "next";
import { Suspense } from "react";

import { DocsSearchForm } from "@/components/DocsSearchForm";
import { SearchResults } from "@/components/SearchResults";
import type { DocPage } from "@/lib/page-search";
import { pagePath } from "@/lib/sitemap";

export const metadata: Metadata = {
  title: "Search",
  description: "Find a page in the Barrels documentation.",
  // Search result pages are not worth indexing; the pages they link to are.
  robots: { index: false, follow: true },
};

/**
 * `/search?q=`. The static export prerenders this page once; the query is read
 * in the browser (SearchResults), so the results appear after the page loads.
 */
export default function SearchPage() {
  const pages: DocPage[] = allHurricanepages.map((page) => ({
    description: page.description,
    path: pagePath(page._meta.path),
    title: page.title,
  }));

  return (
    <div className="mx-auto max-w-2xl space-y-6 py-10">
      <h1 className="text-2xl font-bold text-zinc-900 dark:text-white">
        Search the documentation
      </h1>
      <Suspense fallback={<DocsSearchForm />}>
        <SearchResults pages={pages} />
      </Suspense>
    </div>
  );
}
