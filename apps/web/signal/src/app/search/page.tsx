import type { Route } from "next";
import { PageIntro } from "@/components/editorial";
import { SearchReader } from "@/components/search-reader";
import { getBriefs, getCurrentArticles } from "@/lib/content";
import { getSection } from "@/lib/nav";
import { IS_PREVIEW } from "@/lib/preview";
export const metadata = {
  title: "Search",
  description:
    "Search the sourced summaries and daily editions from Grenada Signal.",
  alternates: { canonical: "/search" },
};
export default function SearchPage() {
  const entries = [
    ...getCurrentArticles().map((article) => ({
      href: `/${article.section}/${article.slug}` as Route,
      title: article.title,
      description: article.dek,
      label: getSection(article.section)?.label ?? article.section,
    })),
    ...getBriefs()
      .filter((brief) => brief.reviewStatus !== "sample")
      .map((brief) => ({
        href: `/today/${brief.date}` as Route,
        title: brief.title,
        description: brief.dek,
        label: "Daily Signal",
      })),
  ];
  return (
    <div className="mx-auto max-w-3xl px-4 py-10 sm:px-8">
      <PageIntro eyebrow="Find your signal" title="What’s on your mind?">
        <p>
          {IS_PREVIEW
            ? "Search the sourced summaries and editions in this editorial preview."
            : "Search the stories and daily editions."}
        </p>
      </PageIntro>
      <SearchReader entries={entries} preview={IS_PREVIEW} />
    </div>
  );
}
