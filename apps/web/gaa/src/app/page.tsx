import { Button } from "@barrelsgd/ui/components/ui/button";
import Image from "next/image";
import Link from "next/link";
import { AirportSign } from "@/components/airport-sign";
import { FormerName } from "@/components/former-name";
import { NewsList } from "@/components/news-list";
import { ProjectList } from "@/components/project-list";
import { SplitSection } from "@/components/split-section";
import { getAirports, getNews, getProjects } from "@/lib/content";
import { pageMetadata } from "@/lib/metadata";
import { shown } from "@/lib/shown";
import { AIRPORT_SITE_URL, SITE_NAME } from "@/lib/site";

const LATEST_NEWS = 3;
const TEXT_LINK =
  "text-gaa-navy focus-visible:ring-ring mt-6 inline-flex min-h-11 items-center rounded-sm font-semibold underline underline-offset-4 outline-none focus-visible:ring-2";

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

export default function HomePage() {
  const airports = getAirports();
  const working = airports.filter((airport) => airport.operational);
  return (
    <>
      <div className="mx-auto grid max-w-7xl lg:grid-cols-[5fr_7fr] lg:gap-10">
        <div className="flex flex-col justify-center px-4 py-10 lg:py-16 lg:pr-0 lg:pl-8">
          <h1 className="font-display text-gaa-navy text-4xl leading-[1.1] font-extrabold text-balance sm:text-5xl">
            We manage and develop Grenada’s airports
          </h1>
          <p className="mt-6 max-w-prose text-lg leading-relaxed">
            The Grenada Airports Authority is the statutory body responsible for
            the country’s airports, in the national interest.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Button asChild size="touch">
              <Link href="/about">About the Authority</Link>
            </Button>
            <Button
              asChild
              className="border-gaa-muted"
              size="touch"
              variant="outline"
            >
              <Link href="/projects">See our projects</Link>
            </Button>
          </div>
        </div>
        <Image
          alt="The entrance of the Grenada Airports Authority head office at Point Salines"
          className="aspect-3/2 size-full object-cover"
          height={683}
          preload
          src="/images/gaa-headquarters.webp"
          width={1024}
        />
      </div>

      <aside
        aria-label="Information for passengers"
        className="bg-gaa-navy-ink text-white"
      >
        <div className="mx-auto flex max-w-7xl flex-col gap-5 px-4 py-8 sm:flex-row sm:items-center sm:justify-between lg:px-8">
          <p className="max-w-prose text-lg leading-relaxed">
            <strong className="font-display block font-bold">
              Are you travelling?
            </strong>
            Flights, check-in, parking and other passenger information are on
            the airport website.
          </p>
          <Button
            asChild
            className="bg-gaa-gold text-gaa-navy-ink hover:bg-gaa-gold/90 self-start focus-visible:ring-white sm:self-auto"
            size="touch"
          >
            <a href={AIRPORT_SITE_URL}>Go to the airport website</a>
          </Button>
        </div>
      </aside>

      <section
        aria-labelledby="our-airports"
        className="mx-auto max-w-7xl px-4 py-12 lg:px-8 lg:py-16"
      >
        <h2
          className="font-display text-gaa-navy text-2xl font-bold sm:text-3xl"
          id="our-airports"
        >
          Our airports
        </h2>
        <ul className="mt-8 grid gap-10 md:grid-cols-[3fr_2fr] md:gap-8">
          {working.map((airport) => (
            <li key={airport.slug}>
              <div className="relative">
                <Image
                  alt={airport.imageAlt}
                  className="h-56 w-full rounded-xl object-cover sm:h-72 lg:h-96"
                  height={900}
                  src={airport.image}
                  width={1600}
                />
                <AirportSign
                  className="absolute bottom-4 left-4"
                  code={airport.iata ?? airport.icao}
                />
              </div>
              <h3 className="font-display text-gaa-navy mt-5 text-xl font-bold">
                {airport.name}
              </h3>
              <FormerName name={airport.formerName} />
              <p className="text-gaa-muted mt-1">{airport.place}</p>
            </li>
          ))}
        </ul>
        <Link className={TEXT_LINK} href="/airports">
          More about our airports
        </Link>
      </section>

      <div className="border-gaa-rule border-t">
        <SplitSection title="Projects and development">
          <ProjectList heading="h3" projects={getProjects()} />
        </SplitSection>
      </div>

      {shown.news ? (
        <div className="border-gaa-rule border-t">
          <SplitSection title="News">
            <NewsList articles={getNews().slice(0, LATEST_NEWS)} heading="h3" />
            <Link className={TEXT_LINK} href="/news">
              All news
            </Link>
          </SplitSection>
        </div>
      ) : null}

      {shown.careers || shown.tenders ? (
        <div className="bg-gaa-mist">
          <div className="mx-auto grid max-w-7xl gap-10 px-4 py-12 sm:grid-cols-2 lg:px-8 lg:py-16">
            {shown.careers ? (
              <section aria-labelledby="work-with-us">
                <h2
                  className="font-display text-gaa-navy text-2xl font-bold"
                  id="work-with-us"
                >
                  Work with us
                </h2>
                <p className="mt-3 max-w-prose leading-relaxed">
                  Careers at the airports. Each position is listed with its
                  closing date.
                </p>
                <Link className={TEXT_LINK} href="/careers">
                  See careers
                </Link>
              </section>
            ) : null}
            {shown.tenders ? (
              <section aria-labelledby="do-business">
                <h2
                  className="font-display text-gaa-navy text-2xl font-bold"
                  id="do-business"
                >
                  Tenders and notices
                </h2>
                <p className="mt-3 max-w-prose leading-relaxed">
                  Invitations to tender and public notices, with their opening
                  and closing dates.
                </p>
                <Link className={TEXT_LINK} href="/tenders">
                  See tenders and notices
                </Link>
              </section>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}
