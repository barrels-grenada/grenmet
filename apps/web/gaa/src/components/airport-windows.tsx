"use client";

import { cn } from "@barrelsgd/ui/lib/utils";
import Image from "next/image";
import { useState } from "react";
import type { Airport } from "@/lib/content";

/**
 * The airports as the windows of an aircraft. The chosen one opens wide, and its
 * years, name and facts stand under it.
 */
export function AirportWindows({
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
    <div className="mt-5 md:mt-7">
      <div className="flex h-82 gap-2 md:h-[clamp(23.75rem,40vw,33.75rem)] md:gap-4.5">
        {airports.map((airport) => {
          const code = airport.iata ?? airport.icao;
          const open = airport.slug === chosen;
          return (
            <button
              aria-controls={`airport-${airport.slug}`}
              aria-expanded={open}
              aria-label={`${code}, ${airport.name}`}
              className={cn(
                "airport-window bg-gaa-navy-ink relative isolate min-w-0 basis-0 cursor-pointer overflow-hidden rounded-[4.625rem] border-[5px] border-white md:rounded-[9rem] md:border-8",
                open ? "grow-[3.4]" : "grow"
              )}
              key={airport.slug}
              onClick={() => setChosen(airport.slug)}
              type="button"
            >
              <Image
                alt=""
                className="object-cover"
                fill
                preload
                sizes="(min-width: 768px) 60vw, 60vw"
                src={airport.image}
                style={{ objectPosition: airport.focus }}
              />
              <span
                className={cn(
                  "font-display text-gaa-navy-ink absolute bottom-3.5 left-1/2 -translate-x-1/2 rounded-full font-extrabold tracking-[-0.04em] md:bottom-8",
                  open
                    ? "bg-gaa-gold px-5 pt-1 pb-2 text-[2.5rem] leading-none md:px-9 md:pb-3.5 md:text-[clamp(4.25rem,8vw,7rem)]"
                    : "bg-white px-2 py-1 text-[15px] leading-tight md:px-4.5 md:py-2 md:text-[clamp(1.25rem,2.4vw,2rem)]"
                )}
              >
                {code}
              </span>
            </button>
          );
        })}
      </div>
      {airports.map((airport) => (
        <div
          className="bg-gaa-navy-ink relative z-10 mt-3 min-h-37 rounded-[1.875rem] px-5.5 pt-4 pb-5 md:mx-auto md:-mt-4.5 md:min-h-0 md:w-[min(40rem,84%)] md:rounded-[2.75rem] md:px-9 md:pb-6 md:text-center"
          hidden={airport.slug !== chosen}
          id={`airport-${airport.slug}`}
          key={airport.slug}
        >
          <p className="text-gaa-gold font-bold">{airport.years}</p>
          <h2 className="font-display text-[1.375rem] leading-tight font-extrabold tracking-[-0.03em] md:text-[1.75rem]">
            {airport.name}
          </h2>
          <p className="mt-1 text-[15px] leading-snug text-white/90 md:text-base">
            {airport.short}
          </p>
          {/* The label of the window would hide this from a screen reader. */}
          <p className="sr-only">Photo: {airport.imageAlt}</p>
        </div>
      ))}
    </div>
  );
}
