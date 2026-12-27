import { allPages } from "content-collections";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CarParkStatus } from "@/components/car-park-status";
import { MdxContent } from "@/components/mdx-content";
import { SectionHero } from "@/components/section-hero";
import { getPage, getSectionPages } from "@/lib/content";
import { formatDate } from "@/lib/content-utils";
import type { Section } from "@/lib/nav";
import { SECTION_LABELS, SECTIONS } from "@/lib/nav";

const RELATED_PAGES = 8;
/** The one content page with something live on it. */
const PARKING_PAGE = "travel/parking-at-mbia";

export function generateStaticParams() {
  return allPages
    .filter((page) => !page.draft)
    .map((page) => ({ section: page.section, slug: page.slug }));
}

function isSection(value: string): value is Section {
  return (SECTIONS as readonly string[]).includes(value);
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ section: string; slug: string }>;
}): Promise<Metadata> {
  const { section, slug } = await params;
  if (!isSection(section)) {
    return {};
  }
  const page = getPage(section, slug);
  if (!page) {
    return {};
  }
  const path = `/${section}/${slug}`;
  return {
    title: page.title,
    description: page.dek,
    alternates: { canonical: path },
    openGraph: { title: page.title, description: page.dek, url: path },
  };
}

export default async function ContentPage({
  params,
}: {
  params: Promise<{ section: string; slug: string }>;
}) {
  const { section, slug } = await params;
  if (!isSection(section)) {
    notFound();
  }
  const page = getPage(section, slug);
  if (!page) {
    notFound();
  }
  const related = getSectionPages(section)
    .filter((p) => p.slug !== slug)
    .slice(0, RELATED_PAGES);

  return (
    <>
      <SectionHero
        dek={section === "news" ? formatDate(page.publishedAt) : page.dek}
        eyebrow={SECTION_LABELS[section]}
        eyebrowHref={`/${section}`}
        title={page.title}
      />
      <div className="mx-auto grid max-w-7xl gap-12 px-4 py-14 lg:grid-cols-[1fr_280px] lg:px-8">
        <div className="min-w-0">
          {`${section}/${slug}` === PARKING_PAGE && <CarParkStatus />}
          <article className="prose prose-slate prose-headings:font-display prose-a:text-gaa-sea prose-headings:text-gaa-navy prose-strong:text-gaa-ink max-w-[75ch] [&_:is(h2,h3,h4)_strong]:text-inherit">
            <MdxContent code={page.body} />
          </article>
        </div>
        {related.length > 0 && (
          <aside aria-label="Related pages">
            <p className="text-gaa-muted text-xs font-semibold tracking-[0.2em] uppercase">
              More in {SECTION_LABELS[section]}
            </p>
            <ul className="border-gaa-rule mt-4 border-l">
              {related.map((p) => (
                <li key={p.slug}>
                  <Link
                    className="text-gaa-muted hover:text-gaa-navy flex min-h-11 items-center px-4 py-2 text-sm transition-colors"
                    href={`/${section}/${p.slug}`}
                  >
                    {p.title}
                  </Link>
                </li>
              ))}
            </ul>
            <Link
              className="text-gaa-navy mt-2 inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4"
              href={`/${section}`}
            >
              All of {SECTION_LABELS[section]}
            </Link>
          </aside>
        )}
      </div>
    </>
  );
}
