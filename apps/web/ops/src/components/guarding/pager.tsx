import { LINK } from "@/components/controls";
import { PAGE_SIZE } from "@/lib/guarding/words";

/** Newer and older, as links that keep the choice of the list. */
export function Pager({
  count,
  href,
  page,
}: Readonly<{ count: number; href: string; page: number }>) {
  const older = page * PAGE_SIZE < count;
  if (page === 1 && !older) return null;
  return (
    <nav aria-label="Pages" className="flex flex-wrap gap-2">
      {page > 1 ? (
        <a className={LINK} href={`${href}&page=${page - 1}`}>
          Newer
        </a>
      ) : null}
      {older ? (
        <a className={LINK} href={`${href}&page=${page + 1}`}>
          Older
        </a>
      ) : null}
    </nav>
  );
}
