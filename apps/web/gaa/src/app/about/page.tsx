import { MdxContent } from "@/components/mdx-content";
import { PageHeader } from "@/components/page-header";
import { getPage } from "@/lib/content";
import { sectionHeadings } from "@/lib/headings";
import { pageMetadata } from "@/lib/metadata";

const page = getPage("about");

export const metadata = pageMetadata({
  title: page.title,
  description: page.lead,
  path: "/about",
});

export default function AboutPage() {
  return (
    <>
      <PageHeader lead={page.lead} title={page.title} />
      <div className="mx-auto grid max-w-7xl gap-x-12 gap-y-8 px-4 py-10 lg:grid-cols-[1fr_3fr] lg:px-8 lg:py-16">
        <nav aria-labelledby="on-this-page">
          <div className="lg:sticky lg:top-6">
            <p className="text-gaa-muted text-sm" id="on-this-page">
              On this page
            </p>
            <ul className="mt-1 flex flex-wrap gap-x-5 lg:block">
              {sectionHeadings(page.content).map((heading) => (
                <li key={heading.id}>
                  <a
                    className="text-gaa-navy focus-visible:ring-ring inline-flex min-h-11 items-center rounded-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-2"
                    href={`#${heading.id}`}
                  >
                    {heading.text}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </nav>
        <MdxContent code={page.body} />
      </div>
    </>
  );
}
