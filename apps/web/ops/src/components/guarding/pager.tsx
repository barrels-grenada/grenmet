import { LINK } from "@/components/controls";
import { PAGE_SIZE } from "@/lib/guarding/words";

/** Newer and older, as links that keep the choice of the list. */
export function Pager({
  count,
  href,
  page,
  words = ["Newer", "Older"],
  param = "page",
}: Readonly<{
  count: number;
  href: string;
  page: number;
  words?: [string, string];
  param?: string;
}>) {
  const older = page * PAGE_SIZE < count;
  if (page === 1 && !older) return null;
  return (
    <nav aria-label="Pages" className="flex flex-wrap gap-2">
      {page > 1 ? (
        <a className={LINK} href={`${href}&${param}=${page - 1}`}>
          {words[0]}
        </a>
      ) : null}
      {older ? (
        <a className={LINK} href={`${href}&${param}=${page + 1}`}>
          {words[1]}
        </a>
      ) : null}
    </nav>
  );
}
