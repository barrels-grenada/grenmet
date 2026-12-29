import Image from "next/image";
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
      <ul className="mx-auto max-w-[85rem] space-y-16 px-5 py-14 md:space-y-28 md:py-24">
        {getAirports().map((airport) => (
          <li
            className="grid items-start gap-x-8 gap-y-5 md:grid-cols-2 lg:gap-x-14"
            key={airport.slug}
          >
            <Image
              alt={airport.imageAlt}
              className="aspect-4/3 w-full rounded-br-[5.625rem] object-cover md:rounded-br-[10rem]"
              height={900}
              src={airport.image}
              style={{ objectPosition: airport.focus }}
              width={1600}
            />
            <div className="flex flex-col items-start">
              <p
                aria-hidden="true"
                className="font-display text-gaa-link text-[clamp(5.5rem,13vw,11.5rem)] leading-[0.84] font-extrabold tracking-[-0.075em]"
              >
                {airport.iata ?? airport.icao}
              </p>
              <h2 className="font-display text-head text-gaa-navy mt-5 font-extrabold">
                {airport.name}
              </h2>
              <FormerName name={airport.formerName} />
              <p className="text-gaa-muted mt-2">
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
                className="mt-4 inline-flex min-h-11 items-center font-bold underline decoration-2 underline-offset-[5px]"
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
