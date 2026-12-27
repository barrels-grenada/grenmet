import { cn } from "@barrelsgd/ui/lib/utils";
import Image from "next/image";
import { AirportSign } from "@/components/airport-sign";
import { FormerName } from "@/components/former-name";
import { MdxContent } from "@/components/mdx-content";
import { PageHeader } from "@/components/page-header";
import { getAirports } from "@/lib/content";
import { pageMetadata } from "@/lib/metadata";
import { AIRPORT_SITE_URL } from "@/lib/site";

const title = "Our airports";
const lead =
  "The Authority is responsible for three airports: two in operation and one that is currently non-operational. Flights, parking and services for passengers are on the airport website.";

export const metadata = pageMetadata({
  title,
  description: lead,
  path: "/airports",
});

export default function AirportsPage() {
  return (
    <>
      <PageHeader lead={lead} title={title} />
      <ul className="divide-gaa-rule mx-auto max-w-7xl divide-y px-4 lg:px-8">
        {getAirports().map((airport) => (
          <li
            className="grid gap-x-12 gap-y-6 py-10 md:grid-cols-2 lg:py-14"
            key={airport.slug}
          >
            <Image
              alt={airport.imageAlt}
              className={cn(
                "h-56 w-full rounded-xl object-cover sm:h-80",
                !airport.operational && "grayscale"
              )}
              height={900}
              src={airport.image}
              width={1600}
            />
            <div className="flex flex-col items-start">
              <AirportSign
                code={airport.iata ?? airport.icao}
                operational={airport.operational}
              />
              <h2 className="font-display text-gaa-navy mt-4 text-2xl leading-snug font-bold sm:text-3xl">
                {airport.name}
              </h2>
              <FormerName name={airport.formerName} />
              <p className="text-gaa-muted mt-1">
                {airport.place}
                {airport.operational ? null : ". Currently non-operational."}
              </p>
              <div className="mt-4">
                <MdxContent code={airport.body} />
              </div>
              <dl className="mt-4 flex gap-8">
                {airport.iata ? (
                  <div>
                    <dt className="text-gaa-muted text-sm">IATA code</dt>
                    <dd className="font-medium">{airport.iata}</dd>
                  </div>
                ) : null}
                <div>
                  <dt className="text-gaa-muted text-sm">ICAO code</dt>
                  <dd className="font-medium">{airport.icao}</dd>
                </div>
              </dl>
              <a
                className="text-gaa-navy focus-visible:ring-ring mt-4 inline-flex min-h-11 items-center rounded-sm font-semibold underline underline-offset-4 outline-none focus-visible:ring-2"
                href={`${AIRPORT_SITE_URL}${airport.sitePath}`}
              >
                {airport.name} on the airport website
              </a>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
