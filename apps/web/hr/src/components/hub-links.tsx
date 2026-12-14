import type { Route } from "next";
import Link from "next/link";
import { env } from "@/env";
import { portalHref } from "@/lib/advanced-links";
import type { HubLink } from "@/lib/hr-screens";

/** A list of screens: own paths stay in this app, portal paths open the portal. */
export function HubLinks({
  label,
  links,
  orgSlug,
}: {
  label: string;
  links: readonly HubLink[];
  orgSlug: string;
}) {
  return (
    <ul aria-label={label} className="space-y-4">
      {links.map((link) => {
        const href = link.ownPath
          ? `/${orgSlug}${link.ownPath}`
          : portalHref(env.GAA_ADMIN_APP_URL, link.portalPath ?? "");
        const className =
          "inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline";
        let anchor = <span className="font-medium">{link.label}</span>;
        if (link.ownPath && href) {
          anchor = (
            <Link className={className} href={href as Route}>
              {link.label}
            </Link>
          );
        } else if (href) {
          anchor = (
            <a className={className} href={href}>
              {link.label}
            </a>
          );
        }
        return (
          <li className="space-y-1" key={link.label}>
            {anchor}
            <p className="text-muted-foreground text-sm">{link.description}</p>
          </li>
        );
      })}
    </ul>
  );
}
