"use client";

import { cn } from "@barrelsgd/ui/lib/utils";
import { PlaneLanding, PlaneTakeoff } from "lucide-react";
import { useSyncExternalStore } from "react";
import { NavLink } from "@/components/nav-link";
import type { Journey } from "@/lib/journeys";
import { JOURNEYS, journeyFromHash } from "@/lib/journeys";

function watchHash(onChange: () => void) {
  // A link of the router changes the address without a hashchange event.
  const history = "navigation" in window ? window.navigation : undefined;
  window.addEventListener("hashchange", onChange);
  history?.addEventListener("currententrychange", onChange);
  return () => {
    window.removeEventListener("hashchange", onChange);
    history?.removeEventListener("currententrychange", onChange);
  };
}

/** The address says which journey is chosen, so a link and the Back button work. */
function useJourney(): Journey {
  return useSyncExternalStore(
    watchHash,
    () => journeyFromHash(window.location.hash),
    () => "departures"
  );
}

const SIGNS = [
  { journey: "departures", Icon: PlaneTakeoff },
  { journey: "arrivals", Icon: PlaneLanding },
] as const;

/** Two panels of one road sign. Each goes to its journey further down. */
export function JourneySign() {
  const chosen = useJourney();
  return (
    <nav
      aria-label="Choose your journey"
      className="grid max-w-[38.75rem] grid-cols-2 overflow-hidden rounded-[14px] border-[3px] border-white"
    >
      {SIGNS.map(({ journey, Icon }) => {
        const current = chosen === journey;
        return (
          <a
            aria-current={current ? "true" : undefined}
            className={cn(
              "focus-visible:outline-gaa-yellow grid min-h-28 items-center gap-x-4 gap-y-2.5 border-white p-3.5 text-[clamp(1.1875rem,5.6vw,1.625rem)] font-extrabold tracking-[-0.02em] first:border-r-[3px] focus-visible:-outline-offset-8 lg:grid-cols-[auto_1fr] lg:px-4.5",
              current ? "text-gaa-green bg-white" : "hover:bg-white/15"
            )}
            href={`#${journey}`}
            key={journey}
          >
            <Icon
              aria-hidden="true"
              className={cn(
                "size-14 rounded-[10px] p-2 md:size-16",
                current ? "bg-gaa-green text-white" : "text-gaa-green bg-white"
              )}
            />
            {JOURNEYS[journey].label}
          </a>
        );
      })}
    </nav>
  );
}

function Plane() {
  return (
    <svg
      aria-hidden="true"
      className="bg-gaa-yellow text-gaa-tar sticky top-[52vh] z-10 -mb-12 size-12 rounded-full p-2.5 md:top-[46vh] md:-mb-16 md:size-16 md:p-3"
      fill="currentColor"
      viewBox="0 0 24 24"
    >
      <path
        d="M12 1.5c-.9 0-1.6 1.2-1.6 2.7v5L2 14.400v2.200l8.400-2.500v4.500l-2.300 1.700v1.700L12 21l3.900 1v-1.700l-2.300-1.700v-4.500l8.400 2.500v-2.200l-8.400-5.200v-5c0-1.500-.7-2.700-1.600-2.700Z"
        transform="rotate(180 12 12)"
      />
    </svg>
  );
}

/** The chosen journey along the yellow taxiway line. */
export function JourneyLine() {
  const journey = useJourney();
  const { steps, title } = JOURNEYS[journey];
  return (
    <section
      aria-labelledby="journey"
      className="on-dark bg-gaa-tar relative text-white"
    >
      {/* Both places exist at all times, so either link lands here. */}
      <span className="absolute top-0" id="departures" />
      <span className="absolute top-0" id="arrivals" />
      <div className="mx-auto max-w-[80rem] px-5 py-16 md:py-24">
        <h2
          aria-live="polite"
          className="text-title max-w-[13ch] font-extrabold"
          id="journey"
        >
          {title}
        </h2>
        <div className="taxi-line mt-10 md:mt-16">
          <Plane />
          <ol key={journey}>
            {steps.map((step) => (
              <li
                className="relative grid items-center gap-x-12 gap-y-2.5 py-6 pl-[4.5rem] md:grid-cols-[5fr_6fr] md:py-9 md:pl-[7.375rem]"
                key={step.sign}
              >
                <p className="text-step font-black">{step.sign}</p>
                <div>
                  <h3 className="text-[clamp(1.5625rem,2.6vw,2.125rem)] leading-tight font-extrabold tracking-[-0.02em]">
                    {step.title}
                  </h3>
                  <p className="mt-2 max-w-[46ch] text-lg text-white/85">
                    {step.text}
                  </p>
                  {step.link ? (
                    <NavLink
                      className="text-gaa-yellow mt-1 inline-flex min-h-11 items-center font-bold underline underline-offset-[5px]"
                      href={step.link.href}
                    >
                      {step.link.label}
                    </NavLink>
                  ) : null}
                </div>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
