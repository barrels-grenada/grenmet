import type { Route } from "next";
import type { GaaEnv } from "@/env";

export interface NavItem {
  readonly href: Route;
  readonly label: string;
}

/** The site's sections. A section that is switched off is in no menu, list or sitemap. */
export function siteSections(
  settings: Pick<GaaEnv, "GAA_SHOW_CAREERS" | "GAA_SHOW_TENDERS">
): NavItem[] {
  return [
    { href: "/about", label: "About" },
    { href: "/leadership", label: "Leadership" },
    { href: "/airports", label: "Airports" },
    { href: "/projects", label: "Projects" },
    { href: "/news", label: "News" },
    ...(settings.GAA_SHOW_CAREERS
      ? [{ href: "/careers" as const, label: "Careers" }]
      : []),
    ...(settings.GAA_SHOW_TENDERS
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
