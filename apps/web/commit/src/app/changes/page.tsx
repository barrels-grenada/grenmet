import type { Metadata } from "next";
import { ChangeFilterList } from "@/components/change-filters";
import { ContentWrapper } from "@/components/post-article";
import { SiteLayout } from "@/components/site-layout";
import { appsWithEntries, buildChangeIndex } from "@/lib/changes";
import { getPosts } from "@/lib/content";

export const metadata: Metadata = {
  title: "All changes | Commit",
  description:
    "Every change in every release, month by month. Filter by app and type of change, or search.",
  alternates: { canonical: "/changes" },
};

export default function ChangesPage() {
  const entries = buildChangeIndex(getPosts());
  return (
    <SiteLayout>
      <ContentWrapper>
        <h1 className="font-display text-3xl/9 font-semibold text-gray-900 dark:text-white">
          All changes
        </h1>
        <p className="mt-2 text-sm/6 text-gray-600 dark:text-gray-400">
          Every entry of every release, newest first. Releases written before
          entries were structured are not listed here; open them from the home
          page.
        </p>
        <div className="mt-8">
          <ChangeFilterList apps={appsWithEntries(entries)} entries={entries} />
        </div>
      </ContentWrapper>
    </SiteLayout>
  );
}
