"use client";

import { cn } from "@barrelsgd/ui/lib/utils";
import type { LucideIcon } from "lucide-react";
import {
  Car,
  ChevronRight,
  Cross,
  Luggage,
  Mail,
  ShoppingBag,
  Utensils,
} from "lucide-react";
import Image from "next/image";
import { useState } from "react";
import { NavLink } from "@/components/nav-link";
import type { DirectoryIcon, Place } from "@/lib/first-page";
import { DIRECTORY } from "@/lib/first-page";

const ICONS: Record<DirectoryIcon, LucideIcon> = {
  bag: Luggage,
  car: Car,
  eat: Utensils,
  "first-aid": Cross,
  mail: Mail,
  shop: ShoppingBag,
};

/**
 * What is where in the airport. A phone shows one place at a time; from a tablet
 * up all three stand side by side. The list does not follow the chosen journey: it
 * stands above the journey, so a longer list would push away the place that a link
 * to "#arrivals" has just landed on.
 */
export function AirportDirectory() {
  const [shown, setShown] = useState<Place>("before");
  return (
    <section
      aria-labelledby="at-the-airport"
      className="mx-auto max-w-[80rem] px-5 py-6 md:py-11"
    >
      <h2 className="text-part font-extrabold" id="at-the-airport">
        What&rsquo;s at the airport
      </h2>
      <fieldset
        aria-label="Where are you?"
        className="border-gaa-ink mt-3.5 grid grid-cols-3 border-b-[3px] md:hidden"
      >
        {DIRECTORY.map(({ place, title }) => (
          <button
            aria-controls={`place-${place}`}
            aria-pressed={place === shown}
            className={cn(
              "min-h-12 cursor-pointer rounded-t-lg px-0.5 pt-0.5 text-[15px] leading-tight font-extrabold [--focus-offset:-4px]",
              place === shown &&
                "bg-gaa-ink text-white [--focus-ring:var(--gaa-yellow)]"
            )}
            key={place}
            onClick={() => setShown(place)}
            type="button"
          >
            {title}
          </button>
        ))}
      </fieldset>
      <div className="md:mt-6 md:grid md:grid-cols-3 md:gap-5 lg:gap-9">
        {DIRECTORY.map(({ entries, image, imageAlt, place, title }) => (
          <div
            className={cn(place !== shown && "hidden md:block")}
            id={`place-${place}`}
            key={place}
          >
            <div className="relative hidden h-[clamp(8.75rem,17vw,14.5rem)] overflow-hidden rounded-[10px] md:block">
              <Image
                alt={imageAlt}
                className="object-cover object-[50%_40%]"
                fill
                sizes="(min-width: 768px) 33vw, 1px"
                src={image}
              />
            </div>
            <h3 className="border-gaa-ink sr-only text-[clamp(1.375rem,2.3vw,1.875rem)] leading-tight font-extrabold tracking-[-0.025em] md:not-sr-only md:mt-3.5 md:border-b-[3px] md:pb-2">
              {title}
            </h3>
            <ul>
              {entries.map((entry) => {
                const Icon = ICONS[entry.icon];
                return (
                  <li
                    className="border-gaa-rule border-b last:border-b-0 md:last:border-b"
                    key={entry.title}
                  >
                    <NavLink
                      className="group grid grid-cols-[auto_1fr_auto] items-center gap-3 py-3"
                      href={entry.href}
                    >
                      <Icon
                        aria-hidden="true"
                        className="bg-gaa-green size-11 rounded-lg p-2.5 text-white"
                      />
                      <span>
                        <span className="block text-lg leading-tight font-extrabold tracking-[-0.01em] underline-offset-4 group-hover:underline">
                          {entry.title}
                        </span>{" "}
                        <span className="text-gaa-muted block text-[15px] leading-snug">
                          {entry.text}
                        </span>
                      </span>
                      <ChevronRight
                        aria-hidden="true"
                        className="text-gaa-green size-5"
                        strokeWidth={3}
                      />
                    </NavLink>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
