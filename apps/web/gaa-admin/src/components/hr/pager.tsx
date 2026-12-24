import { Button } from "@barrelsgd/ui/components/ui/button";

/** The HR lists come in pages of twenty. */
const SIZE = 20;

/**
 * How many there are, and the page buttons when they do not fit on one page. The buttons
 * wrap on a phone. An empty list says so itself.
 */
export function Pager({
  count,
  onPage,
  page,
  what,
}: {
  count: number;
  onPage: (page: number) => void;
  page: number;
  /** One of what is listed: "employee". */
  what: string;
}) {
  const last = Math.max(1, Math.ceil(count / SIZE));
  const total = `${count} ${what}${count === 1 ? "" : "s"}`;
  if (last === 1 && page === 1)
    return count ? <p className="text-sm">{total}</p> : null;
  return (
    <nav
      aria-label={`Pages of ${what}s`}
      className="flex flex-wrap items-center gap-3 text-sm"
    >
      <Button
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
        type="button"
        variant="outline"
      >
        Previous {what}s
      </Button>
      <p>
        Page {page} of {last} · {total}
      </p>
      <Button
        disabled={page >= last}
        onClick={() => onPage(page + 1)}
        type="button"
        variant="outline"
      >
        Next {what}s
      </Button>
    </nav>
  );
}
