"use client";

import { cn } from "@barrelsgd/ui/lib/utils";
import Image from "next/image";
import { Fragment, useState } from "react";
import type { Airport } from "@/lib/content";

const THREE_LETTERS = 3;

/**
 * The airports as their codes, as large as the screen allows. The chosen code
 * is filled with a photo of its airport and opens that photo and its facts.
 */
export function AirportCodes({
  airports,
}: {
  readonly airports: readonly Pick<
    Airport,
    | "focus"
    | "iata"
    | "icao"
    | "image"
    | "imageAlt"
    | "name"
    | "short"
    | "slug"
    | "years"
  >[];
}) {
  const [chosen, setChosen] = useState(airports[0]?.slug);
  return (
    <div className="mt-6 md:mt-9 md:grid md:grid-cols-2 md:grid-rows-[repeat(3,auto)] md:gap-x-8 lg:gap-x-14">
      {airports.map((airport) => {
        const code = airport.iata ?? airport.icao;
        const open = airport.slug === chosen;
        const panel = `airport-${airport.slug}`;
        return (
          <Fragment key={airport.slug}>
            <button
              aria-controls={panel}
              aria-expanded={open}
              aria-label={`${code}, ${airport.name}`}
              className="block w-full cursor-pointer py-1 text-left leading-[0.8] md:col-start-1 md:py-0"
              onClick={() => setChosen(airport.slug)}
              type="button"
            >
              <span
                className={cn(
                  "font-display text-code inline-block pt-[0.02em] pr-[0.06em] pb-[0.05em] font-extrabold",
                  // Four letters take the width of three.
                  code.length > THREE_LETTERS &&
                    "text-[length:calc(var(--text-code)*0.755)]",
                  open ? "photo-code" : "outline-code"
                )}
                style={
                  open
                    ? {
                        backgroundImage: `url(${airport.image})`,
                        backgroundPosition: airport.focus,
                      }
                    : undefined
                }
              >
                {code}
              </span>
            </button>
            <div
              className="relative my-4 overflow-hidden rounded-br-[5.625rem] md:col-start-2 md:row-span-3 md:row-start-1 md:my-0 md:min-h-[31rem] md:rounded-[4px] md:rounded-br-[10rem] lg:min-h-[37.5rem]"
              hidden={!open}
              id={panel}
            >
              <Image
                alt={airport.imageAlt}
                className="aspect-4/3 w-full object-cover md:absolute md:inset-0 md:aspect-auto md:h-full"
                height={900}
                src={airport.image}
                style={{ objectPosition: airport.focus }}
                width={1600}
              />
              <div className="bg-gaa-paper text-gaa-ink px-5 pt-5 pb-6 md:absolute md:bottom-0 md:left-0 md:max-w-[min(26.875rem,86%)] md:px-6 md:py-5 lg:px-7 lg:py-6">
                <p className="text-gaa-link font-bold">{airport.years}</p>
                <h2 className="font-display mt-2 text-[1.6875rem] leading-tight font-extrabold tracking-[-0.03em]">
                  {airport.name}
                </h2>
                <p className="mt-2">{airport.short}</p>
              </div>
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}
