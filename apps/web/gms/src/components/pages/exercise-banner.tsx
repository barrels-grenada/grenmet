"use client";

import {
  useMaybePassed,
  usePassed,
  useWithoutEnded,
} from "@/components/in-force";
import type { AlertsResult } from "@/lib/cap-alerts";
import {
  alertsLevel,
  exerciseStatuses,
  laterWarnings,
  onlyGroups,
} from "@/lib/cap-alerts";
import { startsOf } from "@/lib/stopped-clock";

/**
 * Shown when a message on the page carries a status other than `Actual`. `only`
 * names the hazard groups that the page lists, so a drill elsewhere never puts
 * this banner over a real warning. With both on one page, it says which is which.
 *
 * During a drill — CARIBE WAVE, a national hurricane simulation — the warning
 * surfaces must say so unmistakably. A test message that reads as a live
 * warning is the single worst failure a warning site can have, so this is
 * deliberately loud and sits above the alerts themselves. Its text takes the colour
 * that goes with the yellow, which stays dark in the dark theme too.
 */
export function ExerciseBanner({
  only,
  result,
}: {
  only?: readonly string[];
  result: AlertsResult;
}) {
  const shown = onlyGroups(result, only);
  const known = onlyGroups(useWithoutEnded(result), only);
  const statuses = exerciseStatuses(shown);
  const started = usePassed(startsOf(shown)) > 0;
  const mayHaveStarted = useMaybePassed(startsOf(shown)) > 0;

  if (statuses.length === 0) {
    return null;
  }

  const marked = <span className="font-bold">{statuses.join(" / ")}</span>;
  const listed = alertsLevel(shown) !== "none";
  if (listed || laterWarnings(shown).length > 0) {
    let state = "starts later";
    if (mayHaveStarted) state = "may be in effect";
    if (started) state = "was due to start";
    // Without an answer, past the end shown: other areas may still be under it.
    if (listed) state = "may still be in effect";
    if (alertsLevel(known) !== "none") state = "is in effect";
    return (
      <div className="ui-note mb-6 border-2 p-4 lg:p-5" role="status">
        <p className="text-gm-text-primary text-heading-sm leading-heading-sm font-bold">
          A real warning {state}. An exercise is also running.
        </p>
        <p className="text-body-base text-gm-text-primary leading-body-base mt-1">
          Only the messages marked {marked} below are a test. Follow the advice
          of every other warning.
        </p>
      </div>
    );
  }

  return (
    <div
      className="rounded-gm-card border-gm-risk-red bg-gm-warning-yellow-bg text-gm-warning-yellow-fg mb-6 border-2 p-4 lg:p-5"
      role="alert"
    >
      <p className="text-heading-sm leading-heading-sm font-bold uppercase">
        Exercise — this is a drill
      </p>
      <p className="text-body-base leading-body-base mt-1">
        One or more messages below are marked {marked} and are part of a test,
        not a live warning. Take no protective action on the basis of these
        messages.
      </p>
    </div>
  );
}
