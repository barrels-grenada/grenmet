import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MdxContent } from "@/components/mdx-content";
import { NewsDate } from "@/components/news-list";
import { PageHeader } from "@/components/page-header";
import { getArticle, getNews } from "@/lib/content";
import { pageMetadata } from "@/lib/metadata";
import { shown } from "@/lib/shown";

interface Props {
  readonly params: Promise<{ slug: string }>;
}

export const dynamicParams = false;

// A static export refuses this route without a single address. While news is
// off, or there is no article, it gets one that is not a page; the last build
// step deletes the whole section (scripts/finish-export.mjs).
const NO_ARTICLE = "no-article";

export function generateStaticParams() {
  return shown.news
    ? getNews().map((article) => ({ slug: article.slug }))
    : [{ slug: NO_ARTICLE }];
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const article = getArticle(slug);
  return article
    ? pageMetadata({
        title: article.title,
        description: article.summary,
        path: `/news/${slug}`,
      })
    : {};
}

export default async function NewsArticlePage({ params }: Props) {
  const { slug } = await params;
  const article = getArticle(slug);
  if (!article) {
    notFound();
  }
  return (
    <article>
      <PageHeader back={{ href: "/news", label: "News" }} title={article.title}>
        <p className="text-gaa-muted mt-5">
          <NewsDate date={article.publishedAt} />
        </p>
      </PageHeader>
      <div className="mx-auto max-w-7xl px-4 py-10 lg:px-8 lg:py-16">
        <MdxContent code={article.body} />
      </div>
    </article>
  );
}
