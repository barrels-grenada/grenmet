import { ArrowUpRight } from "lucide-react";
import { AIRLINES, flightStatusPage } from "@/lib/airlines";

/** Every airline with its own page, for when the site has no flight times. */
export function AirlineLinks() {
  return (
    <section aria-labelledby="ask-your-airline">
      <h2
        className="text-[clamp(1.6875rem,3vw,2.375rem)] leading-tight font-extrabold tracking-[-0.025em]"
        id="ask-your-airline"
      >
        Choose your airline
      </h2>
      <ul className="border-gaa-ink mt-6 grid gap-x-12 border-t-[3px] md:grid-cols-2 lg:grid-cols-3">
        {AIRLINES.map((airline) => (
          <li className="border-gaa-rule border-b-2" key={airline.name}>
            <a
              className="flex min-h-18 items-center justify-between gap-3 py-2 underline-offset-[5px] hover:underline"
              href={flightStatusPage(airline)}
            >
              <span>
                <span className="block text-xl leading-tight font-extrabold">
                  {airline.name}
                </span>{" "}
                <span className="text-gaa-muted">
                  {airline.status ? "Flight status" : "Website"}
                </span>
              </span>
              <ArrowUpRight
                aria-hidden="true"
                className="text-gaa-green size-6 shrink-0"
                strokeWidth={2.75}
              />
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
