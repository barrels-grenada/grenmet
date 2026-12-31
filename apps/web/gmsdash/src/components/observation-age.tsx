"use client";

import { ageMinutes, ageText, METAR_STALE_MINUTES } from "@/lib/conditions";
import { usePageClock } from "@/lib/use-page-clock";

interface ObservationAgeProps {
  readonly icao: string;
  readonly observedAt: string;
  /** Epoch ms the page was read on the server. */
  readonly readAt: number;
}

/** The age of a report. It goes on counting while the page stays open. */
export function ObservationAge({
  icao,
  observedAt,
  readAt,
}: ObservationAgeProps) {
  const age = usePageClock(readAt, (now) => ageMinutes(observedAt, now));
  if (age === null) return null;
  if (age <= METAR_STALE_MINUTES) {
    return (
      <p className="text-muted-foreground text-sm">Observed {ageText(age)}.</p>
    );
  }
  // The age stands outside the alert, or every minute would be read aloud.
  return (
    <p className="text-destructive text-sm font-medium">
      This report is {ageText(age)}.{" "}
      <span role="alert">It may no longer reflect conditions at {icao}.</span>
    </p>
  );
}
