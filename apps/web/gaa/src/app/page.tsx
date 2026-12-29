import { ArrowRight } from "lucide-react";
import type { Route } from "next";
import Image from "next/image";
import Link from "next/link";
import { AirportCodes } from "@/components/airport-codes";
import { NewsList } from "@/components/news-list";
import { ProjectPanels } from "@/components/project-panels";
import { SplitSection } from "@/components/split-section";
import { getAirports, getNews, getProjects } from "@/lib/content";
import { pageMetadata } from "@/lib/metadata";
import { shown } from "@/lib/shown";
import { AIRPORT_SITE_URL, CONTACT, SITE_NAME, telHref } from "@/lib/site";

const LATEST_NEWS = 3;
const TEXT_LINK =
  "mt-5 inline-flex min-h-11 items-center font-bold underline decoration-2 underline-offset-[5px]";

export const metadata = {
  ...pageMetadata({
    title: SITE_NAME,
    description:
      "The statutory body responsible for the management, development and oversight of Grenada’s airports.",
    path: "/",
  }),
  // The home page is the name itself, without the "| Grenada Airports Authority" tail.
  title: { absolute: SITE_NAME },
};

function Hero() {
  return (
    <section className="on-dark bg-gaa-navy-ink pb-10 text-white md:pb-14">
      <div className="mx-auto max-w-[85rem] px-5 pt-3 md:pt-6">
        <div className="grid items-end gap-x-8 gap-y-3.5 md:grid-cols-2 lg:gap-x-14">
          <h1 className="font-display max-w-[14ch] text-[clamp(2.0625rem,9.2vw,3.75rem)] leading-[1.04] font-extrabold tracking-[-0.04em] md:text-[clamp(2.375rem,4vw,3.75rem)]">
            We manage and develop Grenada’s airports
          </h1>
          <p className="max-w-[44ch] text-lg text-white/85">
            Two in service today, and the one where it all began. Choose a code
            to see each airport.
          </p>
        </div>
        <AirportCodes airports={getAirports()} />
      </div>
    </section>
  );
}

function Authority() {
  return (
    <section
      aria-labelledby="the-authority"
      className="bg-gaa-sky grid lg:grid-cols-[1.25fr_1fr]"
    >
      <Image
        alt="The entrance of the Grenada Airports Authority head office at Point Salines"
        className="aspect-3/2 w-full object-cover object-top lg:h-full lg:max-h-[44rem]"
        height={683}
        src="/images/gaa-headquarters.webp"
        width={1024}
      />
      <div className="grid content-center gap-x-8 gap-y-5 px-5 py-12 md:grid-cols-2 lg:grid-cols-1 lg:px-16 lg:py-10">
        <h2
          className="font-display text-head text-gaa-navy font-extrabold"
          id="the-authority"
        >
          A public body, working in the national interest
        </h2>
        <div>
          <p className="max-w-[46ch] text-lg">
            The Authority was set up by law. It manages, develops and oversees
            the country’s airports.
          </p>
          <Link className={TEXT_LINK} href="/about">
            About the Authority
          </Link>
        </div>
      </div>
    </section>
  );
}

const DOORS = [
  {
    title: "Travelling?",
    text: "Check-in, parking, shops and everything else for passengers.",
    action: "Airport website",
    href: AIRPORT_SITE_URL,
    look: "on-dark bg-gaa-green text-white",
  },
  {
    title: "Media or filming?",
    text: "Write to Corporate Communications.",
    action: CONTACT.communicationsEmail,
    href: `mailto:${CONTACT.communicationsEmail}`,
    look: "bg-gaa-sky text-gaa-ink",
  },
  {
    title: "Head office",
    text: "Maurice Bishop International Airport, Point Salines, St. George’s",
    action: CONTACT.phones[0],
    href: telHref(CONTACT.phones[0]),
    look: "bg-gaa-paper text-gaa-ink",
  },
] as const;

function Doors() {
  return (
    <section aria-label="Contact">
      <ul className="grid md:grid-cols-3">
        {DOORS.map((door) => (
          <li className={door.look} key={door.title}>
            <a
              className="group flex h-full flex-col justify-between gap-9 px-5 pt-9 pb-7 focus-visible:-outline-offset-8 md:min-h-80 md:gap-12 lg:min-h-95 lg:gap-16 lg:p-9"
              href={door.href}
            >
              <span>
                <strong className="font-display block text-[clamp(2rem,3.2vw,2.875rem)] leading-tight font-extrabold tracking-[-0.04em]">
                  {door.title}
                </strong>
                <span className="mt-3 block max-w-[30ch] text-lg">
                  {door.text}
                </span>
              </span>
              <span className="flex items-center justify-between gap-2 text-lg font-bold md:text-base lg:text-lg">
                {door.action}
                <span className="bg-gaa-navy-ink dark:bg-gaa-blue inline-flex size-12 shrink-0 items-center justify-center rounded-full text-white transition-transform motion-safe:group-hover:translate-x-1.5 lg:size-[3.375rem]">
                  <ArrowRight aria-hidden="true" className="size-6" />
                </span>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Opening({
  title,
  text,
  href,
  action,
}: {
  readonly title: string;
  readonly text: string;
  readonly href: Route;
  readonly action: string;
}) {
  return (
    <div>
      <h2 className="font-display text-head text-gaa-navy font-extrabold">
        {title}
      </h2>
      <p className="mt-4 max-w-[44ch] text-lg">{text}</p>
      <Link className={TEXT_LINK} href={href}>
        {action}
      </Link>
    </div>
  );
}

export default function HomePage() {
  return (
    <>
      <Hero />
      <Authority />
      <section aria-labelledby="what-we-build">
        <h2
          className="font-display text-title text-gaa-navy mx-auto max-w-[85rem] px-5 pt-16 pb-7 font-extrabold md:pt-24 md:pb-10"
          id="what-we-build"
        >
          What we build
        </h2>
        <ProjectPanels heading="h3" projects={getProjects()} />
      </section>

      {shown.news ? (
        <SplitSection title="News">
          <NewsList articles={getNews().slice(0, LATEST_NEWS)} heading="h3" />
          <Link className={TEXT_LINK} href="/news">
            All news
          </Link>
        </SplitSection>
      ) : null}

      {shown.careers || shown.tenders ? (
        <div className="mx-auto grid max-w-[85rem] gap-12 px-5 py-14 sm:grid-cols-2 md:py-20">
          {shown.careers ? (
            <Opening
              action="See careers"
              href="/careers"
              text="Careers at the airports. Each position is listed with its closing date."
              title="Work with us"
            />
          ) : null}
          {shown.tenders ? (
            <Opening
              action="See tenders and notices"
              href="/tenders"
              text="Invitations to tender and public notices, with their opening and closing dates."
              title="Tenders and notices"
            />
          ) : null}
        </div>
      ) : null}

      <Doors />
    </>
  );
}
