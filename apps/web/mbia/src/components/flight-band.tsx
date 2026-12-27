"use client";

import Link from "next/link";
import type { FormEvent } from "react";
import { FlightBoard } from "@/components/flight-board";
import { AIRLINES } from "@/lib/airlines";
import { useFlightData } from "@/lib/use-flight-data";

function openAirline(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  const href = new FormData(event.currentTarget).get("airline");
  const airline = AIRLINES.find((candidate) => candidate.href === href);
  if (airline) {
    window.location.assign(airline.href);
  }
}

/**
 * "Is your flight on time?" The site has no live times, so it sends the reader
 * to their airline. The sample board never shows here: on the first page people
 * would take it for real flights. Movements from the API show under the question.
 */
export function FlightBand() {
  const data = useFlightData();
  return (
    <section aria-labelledby="on-time" className="bg-gaa-yellow">
      <div className="mx-auto grid max-w-[80rem] grid-cols-1 items-center gap-x-12 gap-y-5 px-5 py-8 md:grid-cols-2 lg:grid-cols-[1fr_35rem]">
        <div>
          <h2
            className="text-[clamp(1.6875rem,3vw,2.375rem)] leading-tight font-extrabold tracking-[-0.025em]"
            id="on-time"
          >
            Is your flight on time?
          </h2>
          <p className="mt-1.5">
            This website has no live flight times yet. Your airline has the
            latest.
          </p>
        </div>
        <div>
          <form className="flex gap-2.5" onSubmit={openAirline}>
            <select
              aria-label="Your airline"
              className="border-gaa-ink min-h-14 min-w-0 flex-1 rounded-lg border-2 bg-white px-3.5 pt-0.5 font-bold"
              defaultValue=""
              name="airline"
              required
            >
              <option value="">Choose your airline</option>
              {AIRLINES.map((airline) => (
                <option key={airline.name} value={airline.href}>
                  {airline.name}
                </option>
              ))}
            </select>
            <button
              className="bg-gaa-ink hover:bg-gaa-deep min-h-14 cursor-pointer rounded-lg px-6 pt-0.5 font-extrabold text-white"
              type="submit"
            >
              Go
            </button>
          </form>
          <Link
            className="mt-1 inline-flex min-h-11 items-center font-bold underline underline-offset-[5px]"
            href="/travel/airlines-serving"
          >
            All airlines that fly here
          </Link>
        </div>
        {data.source === "sample" ? null : (
          <div className="min-w-0 md:col-span-2">
            <FlightBoard
              compact
              fetchedAt={data.fetchedAt}
              flights={data.flights}
              source={data.source}
            />
          </div>
        )}
      </div>
    </section>
  );
}
