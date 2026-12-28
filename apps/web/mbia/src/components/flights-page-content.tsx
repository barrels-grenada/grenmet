"use client";

import { AirlineLinks } from "@/components/airline-links";
import { FlightsPageBoard } from "@/components/flights-page-board";
import { SectionHero } from "@/components/section-hero";
import { useFlightData } from "@/lib/use-flight-data";

/** Movements when the API has them, else the way to every airline. */
export function FlightsPageContent() {
  const data = useFlightData();
  return (
    <>
      <SectionHero
        dek={
          data
            ? "Recent aircraft movements at Maurice Bishop International Airport (GND), from OpenSky Network research data."
            : "Live flight times are not shown here. Your airline has the latest for your flight."
        }
        title="Arrivals & departures"
      />
      <div className="mx-auto max-w-[80rem] px-5 pt-12">
        {data ? <FlightsPageBoard data={data} /> : <AirlineLinks />}
      </div>
    </>
  );
}
