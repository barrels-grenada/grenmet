import Image from "next/image";
import Link from "next/link";
import { siteSections } from "@/lib/sections";
import { shown } from "@/lib/shown";
import { AIRPORT_SITE_URL, CONTACT, SITE_NAME, telHref } from "@/lib/site";

const LINK =
  "inline-flex min-h-[2.875rem] items-center font-semibold underline-offset-4 hover:underline";

export function SiteFooter() {
  return (
    <footer className="on-dark bg-gaa-navy-ink text-white">
      <div className="mx-auto grid max-w-[85rem] gap-x-20 gap-y-9 px-5 pt-12 pb-9 lg:grid-cols-[auto_1fr] lg:pt-[4.25rem] lg:pb-11">
        <div>
          <Image
            alt={SITE_NAME}
            className="h-[4.75rem] w-auto"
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
          </address>
        </div>
        <nav aria-label="Footer" className="lg:justify-self-end">
          <ul className="grid grid-cols-2 gap-x-12 sm:grid-cols-3">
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
            <li>
              <a className={LINK} href={telHref(CONTACT.phones[0])}>
                {CONTACT.phones[0]}
              </a>
            </li>
            <li>
              <a className={LINK} href={`mailto:${CONTACT.email}`}>
                {CONTACT.email}
              </a>
            </li>
          </ul>
        </nav>
        <p className="text-[15px] text-white/75 lg:col-span-2">
          © {new Date().getFullYear()} {SITE_NAME}
        </p>
      </div>
    </footer>
  );
}
