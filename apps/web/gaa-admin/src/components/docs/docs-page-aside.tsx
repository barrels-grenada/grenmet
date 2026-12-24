import { ArrowLeftIcon, ArrowRightIcon } from "lucide-react";
import Link from "next/link";
import { docsNeighbours } from "@/lib/docs/chapters";
import { docsPageHref } from "@/lib/docs/pages";
import type { DocsSection } from "@/lib/docs/sections";

/** The sections of a long page, beside it on wide screens. */
export function OnThisPage({ headings }: { headings: DocsSection[] }) {
  if (headings.length < 2) {
    return null;
  }
  return (
    <nav
      aria-label="On this page"
      className="sticky top-20 hidden max-h-[calc(100dvh-6rem)] w-56 shrink-0 overflow-y-auto text-sm xl:block print:hidden"
    >
      <p className="mb-2 font-semibold">On this page</p>
      <ul className="space-y-2 border-l pl-3">
        {headings.map((section) => (
          <li key={section.id}>
            <a
              className="text-muted-foreground hover:text-foreground block leading-5 underline-offset-4 hover:underline"
              href={`#${section.id}`}
            >
              {section.heading}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

const PAGER_LINK =
  "border-border hover:bg-secondary flex flex-col gap-1 rounded-lg border p-4";

export function DocsPager({ path }: { path: string }) {
  const { previous, next } = docsNeighbours(path);
  return (
    <nav
      aria-label="Previous and next page"
      className="mt-12 grid gap-3 border-t pt-6 sm:grid-cols-2 print:hidden"
    >
      {previous && (
        <Link
          className={PAGER_LINK}
          href={docsPageHref(previous.path)}
          rel="prev"
        >
          <span className="text-muted-foreground flex items-center gap-1 text-xs">
            <ArrowLeftIcon aria-hidden="true" className="size-3" />
            Previous
          </span>
          <span className="text-sm font-medium">{previous.title}</span>
        </Link>
      )}
      {next && (
        <Link
          className={`${PAGER_LINK} items-end text-right sm:col-start-2`}
          href={docsPageHref(next.path)}
          rel="next"
        >
          <span className="text-muted-foreground flex items-center gap-1 text-xs">
            Next
            <ArrowRightIcon aria-hidden="true" className="size-3" />
          </span>
          <span className="text-sm font-medium">{next.title}</span>
        </Link>
      )}
    </nav>
  );
}
