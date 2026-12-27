import type { Metadata } from "next";
import { AirportPage } from "@/components/airport-page";

export const metadata: Metadata = {
  title: "Herbert A. Blaize Airport, Carriacou (CRU)",
  description:
    "Herbert A. Blaize Airport near Hillsborough is Carriacou's aviation hub, linking the island with Grenada and neighbouring destinations.",
};

export default function HerbertABlaizePage() {
  return (
    <AirportPage
      eyebrow="Our Airports"
      facts={[
        { label: "IATA / ICAO", value: "CRU / TGPZ" },
        { label: "Location", value: "Hillsborough, Carriacou" },
        { label: "Runway", value: "Single asphalt strip" },
        { label: "Role", value: "Regional hub" },
      ]}
      image="/images/lauriston.jpg"
      imageAlt="Herbert A. Blaize Airport runway beside the sea on Carriacou"
      links={[
        {
          label: "Arrivals & departures",
          href: "/flights?airport=CRU",
        },
        { label: "Airlines serving Grenada", href: "/travel/airlines-serving" },
        {
          label: "Airport development",
          href: "/development/herbert-a-blaize-airport-development",
        },
        {
          label: "Airport history",
          href: "/corporate/herbert-a-blaize-airport-history",
        },
      ]}
      name="Herbert A. Blaize Airport, Carriacou"
      tagline="Your passage to paradise — linking you to Carriacou and beyond."
    >
      <p>
        Herbert A. Blaize Airport (IATA: CRU), called Lauriston Airport until 11
        June 2026, is a key regional airport near Hillsborough on Carriacou.
        Operated by the Grenada Airports Authority, it is the island&rsquo;s
        primary aviation hub, facilitating domestic air travel between Grenada,
        Carriacou and surrounding destinations.
      </p>
      <p>
        The airport features a single asphalt runway and mainly accommodates
        small aircraft on short regional hops — the fastest way between the
        sister isles.
      </p>
      <h2>Strategic upgrades under way</h2>
      <p>
        Under the CATCOP project, the airport is undergoing major upgrades:
        night-landing capability, a runway extension, a new control tower and
        hurricane-resistant infrastructure — positioning the airport for future
        growth and resilience as a critical gateway supporting Carriacou&rsquo;s
        tourism, commerce and regional connectivity.
      </p>
    </AirportPage>
  );
}
