import type { Route } from "next";
import type { GaaEnv } from "@/env";

export interface NavItem {
  readonly href: Route;
  readonly label: string;
}

/** Which of the switched sections this build publishes. */
export interface ShownSections {
  readonly careers: boolean;
  readonly news: boolean;
  readonly tenders: boolean;
}

/**
 * The one rule for what is published. The pages use it (`shown.ts`) and so does
 * the last build step (`scripts/finish-export.mjs`), so they cannot disagree.
 * News also needs an article: an empty section is not published.
 */
export function shownSections(
  settings: Pick<
    GaaEnv,
    "GAA_SHOW_CAREERS" | "GAA_SHOW_NEWS" | "GAA_SHOW_TENDERS"
  >,
  articles: number
): ShownSections {
  return {
    careers: settings.GAA_SHOW_CAREERS,
    news: settings.GAA_SHOW_NEWS && articles > 0,
    tenders: settings.GAA_SHOW_TENDERS,
  };
}

/** The site's sections. A section that is switched off is in no menu, list or sitemap. */
export function siteSections(shown: ShownSections): NavItem[] {
  return [
    { href: "/about", label: "About" },
    { href: "/leadership", label: "Leadership" },
    { href: "/airports", label: "Airports" },
    { href: "/projects", label: "Projects" },
    ...(shown.news ? [{ href: "/news" as const, label: "News" }] : []),
    ...(shown.careers ? [{ href: "/careers" as const, label: "Careers" }] : []),
    ...(shown.tenders
      ? [{ href: "/tenders" as const, label: "Tenders and notices" }]
      : []),
    { href: "/contact", label: "Contact" },
  ];
}

/** `aria-current` of a section link: the page itself, or a page under it. */
export function currentMark(
  pathname: string,
  href: string
): "page" | "true" | undefined {
  if (pathname === href) {
    return "page";
  }
  return pathname.startsWith(`${href}/`) ? "true" : undefined;
}
