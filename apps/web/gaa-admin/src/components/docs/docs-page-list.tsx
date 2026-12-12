import Link from "next/link";
import { docsPageHref, docsPages } from "@/lib/docs/pages";

export function DocsPageList() {
  return (
    <nav aria-label="All documentation pages" className="mt-12">
      <h2 className="text-lg font-semibold">All pages</h2>
      <ul className="mt-3 grid gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
        {docsPages
          .filter((page) => page.path !== "index")
          .map((page) => (
            <li key={page.path}>
              <Link
                className="text-primary underline-offset-4 hover:underline"
                href={docsPageHref(page.path)}
              >
                {page.title}
              </Link>
            </li>
          ))}
      </ul>
    </nav>
  );
}
