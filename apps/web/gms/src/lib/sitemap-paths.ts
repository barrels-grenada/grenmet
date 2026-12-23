import { enabledLocations, locationHref } from "@/lib/locations";
import { FOOTER_GROUP, NAV_SECTIONS, sectionLinks } from "@/lib/nav-sections";

/** Crawlers should skip the one-off redirect from an emailed link. */
export const PRIVATE_DISALLOW = ["/subscribe/status"] as const;

/** Keep private links and noindex pages out of the sitemap. */
const NOT_INDEXED = new Set([
  ...PRIVATE_DISALLOW,
  "/preview",
  "/climate/newsletter/preferences",
]);

/**
 * Every public page the sitemap lists: the home page, each section root and
 * every built navigation link, including the footer group. Planned links are
 * placeholders, so they stay out.
 */
export function sitemapPaths(): string[] {
  const links = [
    ...NAV_SECTIONS.flatMap((section) => [
      { href: section.href, planned: false },
      ...sectionLinks(section),
    ]),
    ...FOOTER_GROUP.links,
  ];
  const paths = new Set<string>(["/"]);
  for (const link of links) {
    if (!(link.planned || NOT_INDEXED.has(link.href))) {
      paths.add(link.href);
    }
  }
  // Each enabled place's own home and today pages (`/carriacou`, `/carriacou/weather`).
  for (const place of enabledLocations()) {
    if (!place.isDefault) {
      paths.add(locationHref(place));
      paths.add(locationHref(place, "/weather"));
    }
  }
  return [...paths];
}
