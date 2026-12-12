"use client";

import { FlightBoard } from "@/components/flight-board";
import { useFlightData } from "@/lib/use-flight-data";

/** The compact board on the home page: sample first, live once fetched. */
export function HomeFlightBoard() {
  const data = useFlightData();
  return (
    <FlightBoard
      compact
      fetchedAt={data.fetchedAt}
      flights={data.flights}
      source={data.source}
    />
  );
}
