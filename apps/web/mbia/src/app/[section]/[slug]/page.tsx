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
      <div className="mx-auto grid max-w-[80rem] gap-12 px-5 py-12 lg:grid-cols-[1fr_20rem] lg:py-20">
        <div className="min-w-0">
          {`${section}/${slug}` === PARKING_PAGE && <CarParkStatus />}
          <article className="prose max-w-[70ch] [&_:is(h2,h3,h4)_strong]:text-inherit">
            <MdxContent code={page.body} />
          </article>
        </div>
        {related.length > 0 && (
          <aside aria-label="Related pages">
            <h2 className="text-[1.625rem] leading-tight font-extrabold tracking-[-0.02em]">
              More in {SECTION_LABELS[section]}
            </h2>
            <ul className="border-gaa-ink mt-4 gap-x-12 border-t-[3px] sm:grid sm:grid-cols-2 lg:block">
              {related.map((p) => (
                <li className="border-gaa-rule border-b-2" key={p.slug}>
                  <Link
                    className="flex min-h-13 items-center py-2 leading-snug font-bold underline-offset-[5px] hover:underline"
                    href={`/${section}/${p.slug}`}
                  >
                    {p.title}
                  </Link>
                </li>
              ))}
            </ul>
            <Link
              className="mt-3 inline-flex min-h-11 items-center font-bold underline underline-offset-[5px]"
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
