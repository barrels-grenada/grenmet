import Image from "next/image";
import Link from "next/link";
import { siteSections } from "@/lib/sections";
import { shown } from "@/lib/shown";
import { AIRPORT_SITE_URL, CONTACT, SITE_NAME, telHref } from "@/lib/site";

const LINK =
  "inline-flex min-h-11 items-center rounded-sm text-white/85 underline-offset-4 outline-none hover:text-white hover:underline focus-visible:ring-2 focus-visible:ring-white";

export function SiteFooter() {
  return (
    <footer className="bg-gaa-navy-ink border-gaa-gold border-t-4 text-sm text-white">
      <div className="mx-auto grid max-w-7xl gap-10 px-4 py-12 md:grid-cols-[1fr_2fr] lg:px-8">
        <div>
          <Image
            alt={SITE_NAME}
            className="h-14 w-auto"
            height={192}
            src="/images/gaa-logo-white.png"
            width={373}
          />
          <address className="mt-6 leading-relaxed text-white/85 not-italic">
            {CONTACT.address.slice(1).map((line) => (
              <span className="block" key={line}>
                {line}
              </span>
            ))}
            <a className={LINK} href={telHref(CONTACT.phones[0])}>
              {CONTACT.phones[0]}
            </a>
            <br />
            <a className={LINK} href={`mailto:${CONTACT.email}`}>
              {CONTACT.email}
            </a>
          </address>
        </div>
        <nav aria-label="Footer">
          <ul className="grid grid-cols-2 gap-x-6 sm:grid-cols-3">
            {siteSections(shown).map((item) => (
              <li key={item.href}>
                <Link className={LINK} href={item.href}>
                  {item.label}
                </Link>
              </li>
            ))}
            <li>
              <Link className={LINK} href="/accessibility">
                Accessibility
              </Link>
            </li>
            <li>
              <Link className={LINK} href="/privacy">
                Privacy
              </Link>
            </li>
            <li>
              <a className={LINK} href={AIRPORT_SITE_URL}>
                Airport website
              </a>
            </li>
          </ul>
        </nav>
      </div>
      <p className="mx-auto max-w-7xl px-4 pb-8 text-white/70 lg:px-8">
        © {new Date().getFullYear()} {SITE_NAME}
      </p>
    </footer>
  );
}
