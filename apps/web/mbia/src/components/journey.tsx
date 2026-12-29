"use client";

import { cn } from "@barrelsgd/ui/lib/utils";
import { Plane, PlaneLanding, PlaneTakeoff } from "lucide-react";
import { useSyncExternalStore } from "react";
import { NavLink } from "@/components/nav-link";
import type { Journey } from "@/lib/journeys";
import { JOURNEYS, journeyFromHash } from "@/lib/journeys";

function watchHash(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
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
      className="grid max-w-[31.25rem] grid-cols-2 overflow-hidden rounded-[14px] border-[3px] border-white"
    >
      {SIGNS.map(({ journey, Icon }) => {
        const current = chosen === journey;
        return (
          <NavLink
            aria-current={current ? "true" : undefined}
            className={cn(
              "flex min-h-15 items-center gap-2 border-white px-2 py-1.5 text-[clamp(1rem,4.6vw,1.375rem)] font-extrabold tracking-[-0.02em] [--focus-offset:-7px] first:border-r-[3px] sm:gap-3 sm:px-3 md:min-h-19",
              current
                ? "text-gaa-green bg-white [--focus-ring:var(--gaa-ink)]"
                : "[--focus-ring:var(--gaa-yellow)] hover:bg-white/15"
            )}
            href={`/#${journey}`}
            key={journey}
          >
            <Icon
              aria-hidden="true"
              className={cn(
                "size-9 shrink-0 rounded-[7px] p-1.5 sm:size-10 lg:size-12",
                current ? "bg-gaa-green text-white" : "text-gaa-green bg-white"
              )}
            />
            {JOURNEYS[journey].label}
          </NavLink>
        );
      })}
    </nav>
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
      <span
        className="absolute top-0 [--focus-ring:transparent]"
        id="departures"
        tabIndex={-1}
      />
      <span
        className="absolute top-0 [--focus-ring:transparent]"
        id="arrivals"
        tabIndex={-1}
      />
      <div className="mx-auto max-w-[80rem] px-5 py-6 md:py-11">
        <h2
          aria-live="polite"
          className="text-part font-extrabold"
          id="journey"
        >
          {title}
        </h2>
        <div className="taxi-way mt-3 md:mt-7">
          <span aria-hidden="true" className="taxi-plane">
            <Plane className="size-4.5 fill-current" strokeWidth={1} />
          </span>
          <ol className="taxi-line" key={journey}>
            {steps.map((step) => (
              <li
                className="relative grid grid-cols-[5.75rem_1fr] gap-2.5 py-2 pl-7 md:block md:pt-8 md:pl-0"
                key={step.sign}
              >
                <p className="text-[1.3125rem] leading-tight font-black tracking-[-0.04em] md:text-[clamp(1.5625rem,3.3vw,2.875rem)] md:leading-none">
                  {step.sign}
                </p>
                <div>
                  <h3 className="text-lg leading-tight font-extrabold tracking-[-0.01em] md:mt-2 lg:text-xl">
                    {step.title}
                  </h3>
                  <p className="mt-0.5 text-[15px] leading-snug text-white/85">
                    {step.text}
                  </p>
                  {step.link ? (
                    <NavLink
                      className="text-gaa-yellow inline-flex min-h-11 items-center text-[15px] font-bold underline underline-offset-4"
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
