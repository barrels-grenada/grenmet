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
export function LinkList({
  links,
  reading = false,
}: {
  links: readonly ListedLink[];
  /** The lines are answers to read, not labels: one column until there is room for two. */
  reading?: boolean;
}) {
  return (
    <ul
      className={`grid gap-2 lg:gap-4 ${reading ? "md:grid-cols-2" : "xs:grid-cols-2"}`}
    >
      {links
        .filter((link) => !isUnfinishedPath(link.href))
        .map((link) => (
          // A last card without a neighbour takes the whole row.
          <li className="last:odd:col-span-full" key={link.href}>
            <a
              className="ui-card group hover:border-gm-blue-ink focus-visible:border-gm-blue-ink flex h-full items-start gap-2 px-3 py-3 sm:gap-3 sm:px-4 sm:py-3 lg:p-5"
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
                  <span className="ui-kicker text-gm-sky-ink">{link.meta}</span>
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
