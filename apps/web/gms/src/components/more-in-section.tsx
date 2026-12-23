"use client";

import { ArrowRightIcon } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { breadcrumbTrail } from "@/lib/breadcrumbs";
import { PUBLIC_NAV_SECTIONS } from "@/lib/nav-sections";

const MOST = 6;

/**
 * Where to go next, at the end of every page: the other finished pages of its
 * section, those of its own group first. Follows the navigation, so a page never
 * ends in white space and never points at one that is not ready. A section's own
 * front page lists them already.
 */
export function MoreInSection() {
  const path = usePathname() ?? "/";
  const [top, group] = breadcrumbTrail(path);
  const section = PUBLIC_NAV_SECTIONS.find(({ href }) => href === top?.href);
  if (!(section && group) || path === section.href) return null;
  const links = [...section.groups]
    .sort(
      (a, b) =>
        Number(b.heading === group.label) - Number(a.heading === group.label)
    )
    .flatMap((item) => item.links)
    .filter(({ href }) => href !== path && !path.startsWith(`${href}/`))
    .slice(0, MOST);
  if (links.length === 0) return null;
  return (
    <nav
      aria-labelledby="more-in-section"
      className="border-gm-border mt-8 border-t pt-5 sm:pt-7 lg:mt-12 print:hidden"
    >
      <h2
        className="font-gm-heading text-gm-heading text-heading-sm leading-heading-sm mb-3 font-bold sm:mb-4"
        id="more-in-section"
      >
        More in {section.label}
      </h2>
      <ul className="grid grid-cols-2 gap-2 lg:grid-cols-3 lg:gap-3">
        {links.map(({ description, href, name }) => (
          <li key={href}>
            <Link
              className="group rounded-gm-card bg-gm-surface hover:bg-gm-surface-panel focus-visible:shadow-gm-focus flex h-full flex-col gap-1 p-3 outline-none sm:p-4"
              href={href as Route}
            >
              <span className="text-body leading-body text-gm-heading flex items-start justify-between gap-2 font-bold group-hover:underline">
                {name}
                <ArrowRightIcon
                  aria-hidden="true"
                  className="text-gm-blue-ink mt-0.5 size-4 shrink-0"
                />
              </span>
              <span className="text-body-sm leading-body-sm text-gm-text-secondary">
                {description}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
