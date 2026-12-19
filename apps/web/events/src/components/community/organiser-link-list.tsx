import { cn } from "@barrelsgd/ui/lib/utils";
import { Globe, Mail, Phone } from "lucide-react";
import type { OrganiserLinks } from "@/domain/types";
import {
  FACEBOOK_PATH,
  INSTAGRAM_PATH,
  TIKTOK_PATH,
  WHATSAPP_PATH,
} from "@/lib/brand-icons";
import type { OrganiserLinkKind } from "@/lib/organiser-links";
import { organiserLinks } from "@/lib/organiser-links";

const BRAND_PATHS: Partial<Record<OrganiserLinkKind, string>> = {
  whatsapp: WHATSAPP_PATH,
  instagram: INSTAGRAM_PATH,
  facebook: FACEBOOK_PATH,
  tiktok: TIKTOK_PATH,
};

/** The icon for a link; decorative, since the link's aria-label names it. */
function LinkIcon({ kind }: { kind: OrganiserLinkKind }) {
  const brand = BRAND_PATHS[kind];
  if (brand) {
    return (
      <svg
        aria-hidden="true"
        className="size-5"
        data-icon={kind}
        fill="currentColor"
        focusable="false"
        viewBox="0 0 24 24"
      >
        <path d={brand} />
      </svg>
    );
  }
  const Icon = kind === "email" ? Mail : Globe;
  if (kind === "phone") {
    return <Phone aria-hidden="true" className="size-5" data-icon={kind} />;
  }
  return <Icon aria-hidden="true" className="size-5" data-icon={kind} />;
}

/**
 * The organiser's website, contact and social links as round icon buttons.
 * Renders nothing when the organiser has set none. External links open in a
 * new tab; every link carries `rel="noopener"`.
 */
export function OrganiserLinkList({
  className,
  links,
}: {
  className?: string;
  links: OrganiserLinks | null | undefined;
}) {
  const items = organiserLinks(links);
  if (items.length === 0) {
    return null;
  }
  return (
    <ul
      aria-label="Organiser links"
      className={cn("flex flex-wrap gap-2", className)}
    >
      {items.map((link) => (
        <li key={link.kind}>
          <a
            aria-label={
              link.external ? `${link.label} (opens in a new tab)` : link.label
            }
            className="focus-visible:ring-events-lime inline-flex size-11 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20 focus-visible:ring-2 focus-visible:outline-none"
            href={link.href}
            rel="noopener"
            target={link.external ? "_blank" : undefined}
            title={link.label}
          >
            <LinkIcon kind={link.kind} />
          </a>
        </li>
      ))}
    </ul>
  );
}
