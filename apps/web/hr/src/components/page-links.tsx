import type { Route } from "next";
import Link from "next/link";

const LINK_CLASS =
  "inline-flex min-h-11 items-center underline underline-offset-4";

/**
 * Previous and next links under a paged list; nothing when one page holds it. A
 * page past the end says so: the list above must not read as empty.
 */
export function PageLinks({
  hrefFor,
  label,
  page,
  pages,
}: {
  hrefFor: (page: number) => Route;
  label: string;
  page: number;
  pages: number;
}) {
  if (pages === 0 || (pages === 1 && page === 1)) {
    return null;
  }
  if (page > pages) {
    return (
      <nav aria-label={label} className="flex flex-wrap items-center gap-4">
        <p className="text-muted-foreground">There is no page {page}.</p>
        <Link className={LINK_CLASS} href={hrefFor(pages)}>
          Go to the last page
        </Link>
      </nav>
    );
  }
  return (
    <nav aria-label={label} className="flex items-center gap-4 text-sm">
      {page > 1 ? (
        <Link className={LINK_CLASS} href={hrefFor(page - 1)}>
          Previous
        </Link>
      ) : null}
      <span>
        Page {page} of {pages}
      </span>
      {page < pages ? (
        <Link className={LINK_CLASS} href={hrefFor(page + 1)}>
          Next
        </Link>
      ) : null}
    </nav>
  );
}
