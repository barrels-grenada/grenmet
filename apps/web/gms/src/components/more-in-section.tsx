"use client";

import { usePathname } from "next/navigation";
import { LinkList } from "@/components/pages/link-list";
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
      <LinkList links={links} />
    </nav>
  );
}
