import type { Route } from "next";
import Link from "next/link";

const LINK_CLASS =
  "inline-flex min-h-11 items-center underline underline-offset-4";

/** Previous and next links under a paged list; nothing when one page holds it. */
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
  if (pages <= 1 && page <= 1) {
    return null;
  }
  return (
    <nav aria-label={label} className="flex items-center gap-4 text-sm">
      {page > 1 ? (
        <Link className={LINK_CLASS} href={hrefFor(page - 1)}>
          Previous
        </Link>
      ) : null}
      <span>
        Page {page} of {Math.max(1, pages)}
      </span>
      {page < pages ? (
        <Link className={LINK_CLASS} href={hrefFor(page + 1)}>
          Next
        </Link>
      ) : null}
    </nav>
  );
}
