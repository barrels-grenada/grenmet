import { siFacebook, siInstagram, siWhatsapp } from "simple-icons";

/*
 * GMS's own social accounts only. X, YouTube and LinkedIn stood here with the
 * network's front page as a placeholder until 22 Dec 2026; add one back when GMS
 * gives its account. Icons are simple-icons marks (CC0), drawn as inline SVG from
 * their path data. simple-icons has no LinkedIn mark: draw "in" as a path, never
 * as text, because visible text must be part of the link's accessible name (WCAG
 * 2.5.3, axe label-content-name-mismatch).
 */
export const SOCIAL: readonly {
  href: string;
  icon: string;
  label: string;
}[] = [
  {
    label: "Facebook",
    href: "https://www.facebook.com/share/1E5eWWgjK8/",
    icon: siFacebook.path,
  },
  {
    label: "Instagram",
    href: "https://www.instagram.com/spiceweather473",
    icon: siInstagram.path,
  },
  {
    label: "WhatsApp",
    href: "https://wa.me/14735345234",
    icon: siWhatsapp.path,
  },
];

/** A brand mark as inline SVG; decorative, the link's aria-label names it. */
export function BrandIcon({ path }: { path: string }) {
  return (
    <svg
      aria-hidden="true"
      className="size-4"
      fill="currentColor"
      focusable="false"
      viewBox="0 0 24 24"
    >
      <path d={path} />
    </svg>
  );
}
