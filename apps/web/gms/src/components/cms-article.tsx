import { Logo } from "@barrelsgd/gms/components/logo";
import { ArrowRightIcon } from "lucide-react";
import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import ReactMarkdown from "react-markdown";
import { FeaturedLink } from "@/components/featured-link";
import { RelatedLinkAnchor } from "@/components/related-link-anchor";
import type { PublishedContent } from "@/lib/cms";
import { fetchContentBySlug, isOptimizableImage } from "@/lib/cms";
import { contentToArticle } from "@/lib/editorial";
import { SITE_DESCRIPTION, SITE_LOCALE } from "@/lib/site-metadata";
import { SITE_NAME } from "@/lib/site-name";

const SECTIONS = {
  "desk-updates": { title: "From the Desk", href: "/explore/updates" },
  stories: { title: "Latest news", href: "/explore/news" },
  "report-notes": { title: "Latest reports", href: "/explore/reports" },
} as const;

/** Running text on the type scale: 16/24 body, condensed h2, a readable measure. */
const PROSE =
  "max-w-prose space-y-4 text-body-base leading-body-base [&_a]:text-gm-blue-ink [&_a]:underline [&_h2]:mt-8 [&_h2]:font-bold [&_h2]:font-gm-heading [&_h2]:text-gm-heading [&_h2]:text-heading-md [&_h2]:leading-heading-md [&_h3]:font-bold [&_h3]:text-gm-heading [&_h3]:text-heading-sm [&_h3]:leading-heading-sm [&_li]:ml-5 [&_ol]:list-decimal [&_ul]:list-disc";

const ASIDE_BOX =
  "flex flex-col gap-2 rounded-gm-card border border-gm-border p-4 text-body leading-body";

/**
 * Page metadata for a CMS article by its full slug: its title, its summary as
 * the description, and the article's Open Graph fields for shared links.
 */
export async function cmsArticleMetadata(slug: string): Promise<Metadata> {
  const result = await fetchContentBySlug(slug);
  // The page says the article cannot be retrieved right now: that answer is
  // not for search engines to index.
  if (result.status === "unavailable") {
    return { title: "GMS article", robots: { index: false, follow: false } };
  }
  const article = result.articles[0];
  if (!article) return { title: "GMS article" };
  const description = article.summary || SITE_DESCRIPTION;
  // The sharing picture: the general social image, then the cover (the CMS
  // picks the first; older feeds send only the cover).
  const image = article.socialImageUrl ?? article.imageUrl;
  return {
    title: article.title,
    description,
    openGraph: {
      type: "article",
      title: article.title,
      description,
      siteName: SITE_NAME,
      locale: SITE_LOCALE,
      publishedTime: article.publishedAt ?? undefined,
      modifiedTime: article.updatedAt,
      ...(image ? { images: [{ url: image }] } : {}),
    },
  };
}

/**
 * An editorial article: its headline on the navy page top, its picture, then the
 * text. The aside always points to the official forecast, so a story is never
 * mistaken for a product.
 */
export async function CmsArticle({ slug }: { slug: string }) {
  const result = await fetchContentBySlug(slug);
  if (result.status === "unavailable") {
    return (
      <p className="text-body-base leading-body-base py-6" role="status">
        This article cannot be retrieved right now. Please try again later.
      </p>
    );
  }
  const content = result.articles[0];
  if (!content) notFound();
  return <CmsArticleBody content={content} />;
}

/**
 * The article as it reads on the site. A draft preview renders through this
 * too, so the preview cannot differ from the published page.
 */
export function CmsArticleBody({ content }: { content: PublishedContent }) {
  const article = contentToArticle(content);
  const section = SECTIONS[content.collection];
  // The main link is a card; the others are plain links beneath it.
  const links = content.relatedLinks ?? [];
  // An issued product stays a plain link (owner, 29 Oct 2026): only a
  // warning or a GMS page becomes the card.
  const main = links.find(
    (link) => link.isMain && (link.type === "cap" || link.type === "page")
  );
  const others = links.filter((link) => link !== main);

  return (
    <>
      <header className="gm-band-end text-gm-text-inverse relative mb-5 pt-1 pb-5 sm:mb-8 sm:pb-7 lg:pb-9">
        {content.category && (
          <p className="text-gm-accent text-body-sm leading-body-sm mb-1 font-semibold">
            {content.category}
          </p>
        )}
        <h1 className="font-gm-heading text-heading-lg leading-heading-lg sm:text-gm-display max-w-[28ch] font-bold text-balance">
          {article.title}
        </h1>
        <p className="text-body-base leading-body-base mt-2 max-w-prose text-pretty">
          {article.summary}
        </p>
        <p className="text-body-sm leading-body-sm mt-3 flex items-center gap-2">
          <Logo className="size-6" variant="icon" />
          {content.authorRole ?? "Grenada Meteorological Service"} ·{" "}
          {article.published}
        </p>
      </header>

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_17.5rem]">
        <article className="min-w-0">
          {content.imageUrl && (
            <figure className="mb-5 max-w-3xl sm:mb-7">
              <div className="rounded-gm-card bg-gm-surface-panel relative aspect-video overflow-clip">
                <Image
                  alt={content.imageAlt ?? ""}
                  className="object-cover"
                  fill
                  priority
                  sizes="(min-width: 1024px) 48rem, 100vw"
                  src={content.imageUrl}
                  unoptimized={!isOptimizableImage(content.imageUrl)}
                />
              </div>
              <figcaption className="text-caption text-gm-text-secondary leading-caption mt-1.5">
                {[content.imageCaption, article.imageCredit]
                  .filter(Boolean)
                  .join(" · ")}
              </figcaption>
            </figure>
          )}
          <div>
            {article.body ? (
              <div className={PROSE}>
                <ReactMarkdown>{article.body}</ReactMarkdown>
              </div>
            ) : (
              article.sections?.map((part) => (
                <section className={PROSE} key={part.heading}>
                  <h2>{part.heading}</h2>
                  {part.paragraphs.map((p) => (
                    <p key={p}>{p}</p>
                  ))}
                </section>
              ))
            )}
          </div>

          {Boolean(article.sources?.length) && (
            <p className="border-gm-border text-body-sm text-gm-text-secondary leading-body-sm mt-8 max-w-prose border-t pt-3">
              Further reading:{" "}
              {article.sources?.map((source, i) => (
                <span key={source.url}>
                  {i > 0 && " · "}
                  <a className="text-gm-blue-ink underline" href={source.url}>
                    {source.title}
                  </a>
                </span>
              ))}
            </p>
          )}
        </article>

        <aside className="flex flex-col gap-4 self-start lg:sticky lg:top-28">
          {main && <FeaturedLink link={main} />}
          <div
            className={`${ASIDE_BOX} bg-gm-surface-panel border-transparent`}
          >
            <h2 className="text-gm-text-secondary text-label leading-label font-bold tracking-wider uppercase">
              Official forecast
            </h2>
            <Link
              className="text-gm-blue-ink flex items-center gap-1 font-semibold hover:underline"
              href="/weather"
            >
              Today&apos;s forecast
              <ArrowRightIcon aria-hidden="true" className="size-4" />
            </Link>
            <Link
              className="text-gm-blue-ink flex items-center gap-1 font-semibold hover:underline"
              href="/alerts"
            >
              Warnings in effect
              <ArrowRightIcon aria-hidden="true" className="size-4" />
            </Link>
          </div>

          {others.length > 0 && (
            <section aria-labelledby="related-links" className={ASIDE_BOX}>
              <h2
                className="text-gm-text-secondary text-label leading-label font-bold tracking-wider uppercase"
                id="related-links"
              >
                Sources and related
              </h2>
              <ul className="flex flex-col gap-1.5">
                {others.map((link) => (
                  <li key={link.url}>
                    <RelatedLinkAnchor link={link} />
                  </li>
                ))}
              </ul>
            </section>
          )}

          <Link
            className="text-body text-gm-blue-ink leading-body flex items-center gap-1 font-semibold hover:underline"
            href={section.href}
          >
            More from {section.title}
          </Link>
        </aside>
      </div>
    </>
  );
}
