"use client";

import { FlightsPageBoard } from "@/components/flights-page-board";
import { SectionHero } from "@/components/section-hero";
import { useFlightData } from "@/lib/use-flight-data";

/** The hero line says whether the board is sample or live, so it follows the data. */
export function FlightsPageContent() {
  const data = useFlightData();
  const isSample = data.source === "sample";
  return (
    <>
      <SectionHero
        dek={
          isSample
            ? "Sample schedule, not live flights: example arrivals and departures for Maurice Bishop International Airport (GND) and Herbert A. Blaize Airport, Carriacou (CRU)."
            : "Recent aircraft movements at Maurice Bishop International Airport (GND), from OpenSky Network research data."
        }
        title="Arrivals & departures"
      />
      <div className="mx-auto max-w-[80rem] px-5 pt-12">
        <FlightsPageBoard data={data} />
      </div>
    </>
  );
}
