import { PrivacyChoicesButton } from "@barrelsgd/ui/components/consent-prompt";
import { Mail, MapPin, Phone } from "lucide-react";
import type { Route } from "next";
import Image from "next/image";
import Link from "next/link";
import { NAV_GROUPS } from "@/lib/nav";

const FOOTER_GROUPS = NAV_GROUPS.filter((g) =>
  ["Travel Guide", "At the Airport", "Business", "Corporate"].includes(g.label)
);

export function SiteFooter() {
  return (
    <footer className="bg-gaa-navy-ink text-white">
      <div className="bg-gaa-gold h-1" />
      <div className="mx-auto grid max-w-7xl grid-cols-2 gap-x-6 gap-y-10 px-4 py-14 md:grid-cols-4 lg:grid-cols-6 lg:px-8">
        <div className="col-span-2 md:col-span-4 lg:col-span-2">
          <Image
            alt="Grenada Airports Authority"
            className="h-14 w-auto"
            height={56}
            src="/images/gaa-logo-white.png"
            width={110}
          />
          <p className="mt-4 max-w-xs text-sm leading-relaxed text-white/70">
            Gateway to the Spice of the Caribbean — connecting you to Grenada,
            Carriacou &amp; Petite Martinique and beyond.
          </p>
          <ul className="mt-6 text-sm text-white/80">
            <li className="mb-2 flex items-start gap-2.5">
              <MapPin aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              Maurice Bishop International Airport, St. George&rsquo;s, Grenada
            </li>
            <li>
              <a
                className="flex min-h-11 items-center gap-2.5 transition-colors hover:text-white"
                href="tel:+14734444555"
              >
                <Phone aria-hidden="true" className="size-4 shrink-0" />
                +1 (473) 444-4555
              </a>
            </li>
            <li>
              <a
                className="flex min-h-11 items-center gap-2.5 transition-colors hover:text-white"
                href="mailto:gaa@gaa.gd"
              >
                <Mail aria-hidden="true" className="size-4 shrink-0" />
                gaa@gaa.gd
              </a>
            </li>
          </ul>
        </div>
        {FOOTER_GROUPS.map((group) => (
          <nav aria-label={group.label} key={group.label}>
            <Link
              className="font-display hover:text-gaa-gold flex min-h-11 items-center text-sm font-bold tracking-wider text-white uppercase"
              href={group.href as Route}
            >
              {group.label}
            </Link>
            <ul>
              {group.links.map((link) => (
                <li key={link.href}>
                  <Link
                    className="flex min-h-11 items-center py-1.5 text-sm leading-snug text-white/70 transition-colors hover:text-white lg:min-h-9"
                    href={link.href as Route}
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
      <div className="border-t border-white/10">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-3 px-4 py-5 text-xs text-white/60 sm:flex-row lg:px-8">
          <p>
            © {new Date().getFullYear()} Grenada Airports Authority. All rights
            reserved.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-x-5">
            <Link
              className="inline-flex min-h-11 items-center transition-colors hover:text-white"
              href="/flights"
            >
              Flight Information
            </Link>
            <Link
              className="inline-flex min-h-11 items-center transition-colors hover:text-white"
              href="/corporate/accessibility"
            >
              Accessibility
            </Link>
            <Link
              className="inline-flex min-h-11 items-center transition-colors hover:text-white"
              href="/privacy"
            >
              Privacy
            </Link>
            <PrivacyChoicesButton className="inline-flex min-h-11 cursor-pointer items-center transition-colors hover:text-white" />
            <Link
              className="inline-flex min-h-11 items-center transition-colors hover:text-white"
              href="/contact"
            >
              Contact
            </Link>
          </div>
        </div>
      </div>
    </footer>
  );
}
