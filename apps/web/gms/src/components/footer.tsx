import { Logo } from "@barrelsgd/gms/components/logo";
import { PrivacyChoicesButton } from "@barrelsgd/ui/components/consent-prompt";
import { BellIcon, MailIcon, PhoneIcon, SirenIcon } from "lucide-react";
import Link from "next/link";
import { BrandIcon, SOCIAL } from "@/components/social-links";
import { GMS_CONTACTS } from "@/lib/contacts";
import { isUnfinishedPath } from "@/lib/nav-sections";

// A link to an unfinished page is not drawn; it returns when the page does.
const COLUMNS = [
  {
    heading: "Weather",
    links: [
      { label: "Forecasts", href: "/weather" },
      { label: "Radar", href: "/weather/radar" },
      { label: "Satellite", href: "/weather/satellite" },
      { label: "Tropics", href: "/weather/tropics" },
      { label: "Observations", href: "/weather/observations" },
    ],
  },
  {
    heading: "Alerts & marine",
    links: [
      { label: "Alerts in effect", href: "/alerts" },
      { label: "Get alerts", href: "/alerts/get-alerts" },
      { label: "Marine forecast", href: "/marine/forecast" },
      { label: "Tides", href: "/marine/tides" },
      { label: "Marine safety", href: "/marine/safety" },
    ],
  },
  {
    heading: "Climate & services",
    links: [
      { label: "Climate", href: "/climate" },
      { label: "Climate data", href: "/climate/historical" },
      { label: "Aviation", href: "/services/aviation" },
      { label: "Agriculture", href: "/services/agriculture" },
      { label: "Events", href: "/services/tourism/events" },
    ],
  },
  {
    heading: "About",
    links: [
      { label: "About GMS", href: "/about" },
      { label: "Contact", href: "/about/contact" },
      { label: "Careers", href: "/about/careers" },
      { label: "For media", href: "/about/media" },
      { label: "GMS Weather app", href: "/app-guide" },
    ],
  },
] as const;

const LEGAL_LINKS = [
  { label: "Sitemap", href: "/sitemap" },
  { label: "Website help", href: "/help" },
  { label: "Accessibility", href: "/accessibility" },
  { label: "Privacy", href: "/privacy" },
  { label: "Disclaimer", href: "/disclaimer" },
] as const;

const LINK =
  "hover:text-gm-text-inverse inline-flex min-h-11 items-center hover:underline";

const TILE =
  "bg-gm-text-inverse/10 hover:bg-gm-text-inverse/15 text-gm-text-inverse flex min-h-11 rounded-lg px-3 py-2";

/** A phone number to tap: what it is above, the number below. */
function PhoneTile({
  label,
  number,
  tel,
}: {
  label: string;
  number: string;
  tel: string;
}) {
  return (
    <a className={`${TILE} flex-col justify-center`} href={`tel:${tel}`}>
      <span className="text-gm-accent text-caption leading-caption flex items-center gap-1.5 font-semibold">
        <PhoneIcon aria-hidden="true" className="size-3.5 shrink-0" />
        {label}
      </span>{" "}
      <span className="text-body-sm leading-body-sm font-bold tabular-nums">
        {number}
      </span>
    </a>
  );
}

/**
 * Bold sky footer: from a bright top down to deep navy, brand block and four link columns. The band is
 * full window width; its rows align to the page column (`max-w-6xl`, as the
 * header does).
 */
export function Footer() {
  const copyright = `Copyright © Grenada Airports Authority ${new Date().getFullYear()}, Grenada Meteorological Service`;

  return (
    <footer className="from-gm-sky-mid to-gm-navy text-body text-gm-text-inverse/80 leading-body lg:text-body-base lg:leading-body-base relative bg-linear-to-b to-[26rem] sm:to-[18rem]">
      {/* Alerts sign-up and emergency advice open the footer (owner, 1 Nov 2026). */}
      <div className="mx-auto grid max-w-6xl gap-3 px-4 pt-6 sm:px-6 sm:pt-10 lg:grid-cols-[3fr_2fr] xl:px-8">
        <section
          aria-labelledby="footer-alerts-title"
          className="rounded-gm-card from-gm-cloud to-gm-sky text-gm-navy relative isolate flex flex-col gap-3 overflow-hidden bg-linear-to-br p-4 sm:p-5"
        >
          <BellIcon
            aria-hidden="true"
            className="absolute -right-4 -bottom-6 -z-10 size-32 -rotate-12 opacity-20"
            strokeWidth={1.25}
          />
          <div>
            <div>
              <h2
                className="text-body-base text-gm-navy leading-body-base font-bold"
                id="footer-alerts-title"
              >
                Get official alerts first
              </h2>
              <p className="text-body-sm leading-body-sm">
                We send alerts the moment we issue them, by email or browser
                notifications.
              </p>
            </div>
          </div>
          <Link
            className="gm-press bg-gm-navy text-body text-gm-text-inverse leading-body flex h-11 w-fit items-center justify-center rounded-md px-4 font-bold"
            href="/alerts/get-alerts"
          >
            Get alerts
          </Link>
        </section>
        <section
          aria-labelledby="footer-emergency-title"
          className="rounded-gm-card bg-gm-scrim text-body-sm text-gm-text-inverse leading-body-sm relative isolate flex flex-col justify-center gap-1 overflow-hidden p-4 sm:p-5"
        >
          <SirenIcon
            aria-hidden="true"
            className="absolute -right-4 -bottom-6 -z-10 size-32 rotate-6 opacity-15"
            strokeWidth={1.25}
          />
          <h2
            className="text-body-base text-gm-text-inverse leading-body-base font-bold"
            id="footer-emergency-title"
          >
            In an emergency
          </h2>
          <p>
            <a className="font-bold underline" href="tel:911">
              Call 911
            </a>
            . Follow instructions from the National Disaster Management Agency
            (NaDMA) and the police.
          </p>
          <p>
            Local radio carries official warnings if power or internet is down.
          </p>
        </section>
      </div>
      <div className="mx-auto grid max-w-6xl gap-x-6 gap-y-3 px-4 pt-6 pb-3 sm:grid-cols-2 sm:gap-y-8 sm:px-6 sm:pt-10 sm:pb-8 lg:grid-cols-[1.4fr_repeat(4,minmax(0,1fr))] xl:px-8">
        <div className="flex flex-col gap-3 pb-1 sm:col-span-2 lg:col-span-1">
          <Link
            aria-label="Grenada Meteorological Service — home"
            className="dark w-fit"
            href="/"
          >
            <Logo className="h-10 w-auto" variant="primary" />
          </Link>
          <p className="text-body-sm leading-body-sm lg:text-body lg:leading-body max-w-sm">
            <b className="text-gm-text-inverse">
              Grenada Meteorological Service
            </b>
            <br />A department of the Grenada Airports Authority. Maurice Bishop
            International Airport, St. George.
          </p>
          <address className="grid grid-cols-[2fr_3fr] gap-2 not-italic lg:grid-cols-1">
            <PhoneTile
              label="Main line"
              number={GMS_CONTACTS.mainLine.label}
              tel={GMS_CONTACTS.mainLine.tel}
            />
            <PhoneTile
              label="Forecast office"
              number={GMS_CONTACTS.forecastOffice.short}
              tel={GMS_CONTACTS.forecastOffice.tel}
            />
          </address>
          <div className="flex flex-wrap gap-2">
            <a
              className={`${TILE} text-body-sm leading-body-sm grow items-center gap-2 font-bold`}
              href={`mailto:${GMS_CONTACTS.email}`}
            >
              <MailIcon
                aria-hidden="true"
                className="text-gm-accent size-4 shrink-0"
              />
              {GMS_CONTACTS.email}
            </a>
            <ul aria-label="GMS on social media" className="flex gap-2">
              {SOCIAL.map((s) => (
                <li key={s.label}>
                  <a
                    aria-label={`GMS on ${s.label}`}
                    className="bg-gm-text-inverse/10 text-gm-text-inverse hover:bg-gm-text-inverse/20 flex size-11 items-center justify-center rounded-lg"
                    href={s.href}
                    rel="noopener noreferrer"
                    target="_blank"
                  >
                    <BrandIcon path={s.icon} />
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </div>

        {COLUMNS.map((column) => (
          <nav
            aria-label={column.heading}
            className="border-gm-text-inverse/15 max-sm:border-t max-sm:pt-3"
            key={column.heading}
          >
            <h2 className="text-gm-accent text-label leading-label lg:text-caption lg:leading-caption font-bold tracking-wider uppercase sm:mb-3">
              {column.heading}
            </h2>
            {/* Phones: links run on in rows; wider: a column each. */}
            <ul className="flex flex-wrap gap-x-5 sm:flex-col sm:gap-2">
              {column.links
                .filter((link) => !isUnfinishedPath(link.href))
                .map((link) => (
                  <li key={link.href}>
                    <Link className={LINK} href={link.href}>
                      {link.label}
                    </Link>
                  </li>
                ))}
            </ul>
          </nav>
        ))}
      </div>

      <div className="border-gm-text-inverse/15 border-t">
        <div className="text-body-sm leading-body-sm lg:text-body lg:leading-body mx-auto flex max-w-6xl flex-wrap items-center gap-x-5 px-4 py-3 sm:gap-y-2 sm:px-6 sm:py-4 xl:px-8">
          <p className="text-body-sm leading-body-sm lg:text-body lg:leading-body">
            {copyright}
          </p>
          <ul className="flex flex-wrap gap-x-5 sm:gap-y-2 lg:ml-auto">
            {LEGAL_LINKS.map((link) => (
              <li key={link.href}>
                <Link className={LINK} href={link.href}>
                  {link.label}
                </Link>
              </li>
            ))}
            {/* Cookie choices live here, not in a floating button that covers content on phones. */}
            <li>
              <PrivacyChoicesButton className={`${LINK} cursor-pointer`} />
            </li>
          </ul>
        </div>
      </div>
    </footer>
  );
}
