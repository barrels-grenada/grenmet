import { ArrowRightIcon } from "lucide-react";
import { isUnfinishedPath } from "@/lib/nav-sections";

export interface ListedLink {
  description: string;
  href: string;
  meta?: string;
  name: string;
}

/**
 * Card list of onward links: downloads, publications, related pages. A page that
 * only says "not yet" is left out.
 */
export function LinkList({ links }: { links: readonly ListedLink[] }) {
  return (
    <ul className="grid grid-cols-2 gap-2 lg:gap-3">
      {links
        .filter((link) => !isUnfinishedPath(link.href))
        .map((link) => (
          <li key={link.href}>
            <a
              className="group rounded-gm-card border-gm-border bg-background hover:border-gm-blue-ink focus-visible:border-gm-blue-ink flex h-full items-start gap-2 border px-3 py-2.5 sm:gap-3 sm:px-3.5 sm:py-3 lg:p-5"
              href={link.href}
            >
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="text-body-base text-gm-heading leading-body-base font-bold group-hover:underline">
                  {link.name}
                </span>
                <span className="text-body-sm text-gm-text-secondary leading-body-sm sm:text-body sm:leading-body">
                  {link.description}
                </span>
                {link.meta && (
                  <span className="text-gm-sky-ink text-label leading-label font-bold tracking-wider uppercase">
                    {link.meta}
                  </span>
                )}
              </span>
              <ArrowRightIcon
                aria-hidden="true"
                className="text-gm-blue-ink mt-1 size-4 shrink-0"
              />
            </a>
          </li>
        ))}
    </ul>
  );
}
