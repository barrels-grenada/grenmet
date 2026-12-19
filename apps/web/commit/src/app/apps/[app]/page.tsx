import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ChangeList } from "@/components/change-list";
import { ContentWrapper } from "@/components/post-article";
import { SiteLayout } from "@/components/site-layout";
import type { AppSlug } from "@/lib/apps";
import { APP_LABELS, appLabel } from "@/lib/apps";
import {
  appPath,
  appsWithEntries,
  buildChangeIndex,
  filterEntries,
  NO_FILTERS,
} from "@/lib/changes";
import { getPosts } from "@/lib/content";

// Static export: one page per app that has entries, nothing on demand.
export const dynamicParams = false;

export function generateStaticParams() {
  return appsWithEntries(buildChangeIndex(getPosts())).map((app) => ({ app }));
}

interface Props {
  params: Promise<{ app: string }>;
}

function isApp(value: string): value is AppSlug {
  return Object.hasOwn(APP_LABELS, value);
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { app } = await params;
  if (!isApp(app)) {
    return {};
  }
  return {
    title: `${appLabel(app)} changes | Commit`,
    description: `What changed in ${appLabel(app)}, release by release.`,
    alternates: {
      canonical: appPath(app),
      types: { "application/rss+xml": `${appPath(app)}/feed.xml` },
    },
  };
}

export default async function AppPage({ params }: Props) {
  const { app } = await params;
  if (!isApp(app)) {
    notFound();
  }
  const entries = filterEntries(buildChangeIndex(getPosts()), {
    ...NO_FILTERS,
    app,
  });
  if (entries.length === 0) {
    notFound();
  }
  return (
    <SiteLayout>
      <ContentWrapper>
        <h1 className="font-display text-3xl/9 font-semibold text-gray-900 dark:text-white">
          {appLabel(app)}
        </h1>
        <p className="mt-2 text-sm/6 text-gray-600 dark:text-gray-400">
          Every change to {appLabel(app)}, newest first.{" "}
          <a
            className="font-medium text-sky-700 underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 dark:text-sky-300"
            href={`${appPath(app)}/feed.xml`}
          >
            RSS feed
          </a>
          {" · "}
          <a
            className="font-medium text-sky-700 underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 dark:text-sky-300"
            href="/changes"
          >
            All changes
          </a>
        </p>
        <ChangeList entries={entries} />
      </ContentWrapper>
    </SiteLayout>
  );
}
