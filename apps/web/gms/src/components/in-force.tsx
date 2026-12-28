"use client";

import type { ReactNode } from "react";
import { useSyncExternalStore } from "react";
import type { AlertsResult } from "@/lib/cap-alerts";
import {
  endsOf,
  isStopped,
  knownInForce,
  latestPassed,
  onStoppedClock,
  startsOf,
  withoutEnded,
} from "@/lib/stopped-clock";

/*
 * A page that gets no answer keeps its last warnings under a notice (`KeepCurrent`).
 * These take care that a warning isn't shown as in force then past the end that the page
 * knows. In a list that is the end of one part: the warning may go on in another area, so
 * the page never calls it ended either (`EndPassed`).
 * While the site answers they change nothing.
 */

/** The latest of these times that the page has passed without an answer; 0 for none. */
export const usePassed = (times: readonly number[]) =>
  useSyncExternalStore(
    onStoppedClock,
    () => latestPassed(times),
    () => 0
  );

/** Whether the page gets no answer. */
export const useStopped = () =>
  useSyncExternalStore(onStoppedClock, isStopped, () => false);

/** The warnings as a status in words may name them; see `knownInForce`. */
export function useInForce(alerts: AlertsResult): AlertsResult {
  const passed = usePassed([...endsOf(alerts), ...startsOf(alerts)]);
  return useStopped() ? knownInForce(alerts, passed) : alerts;
}

/** The warnings without those whose shown end has passed. An empty answer is no all-clear. */
export function useWithoutEnded(alerts: AlertsResult): AlertsResult {
  return withoutEnded(alerts, usePassed(endsOf(alerts)));
}

/**
 * Put this around any words that say there is nothing in effect, or all is clear. A page
 * that gets no answer can't know that, also when nothing on it starts or ends.
 */
export function WhileKnown({
  children,
  over = "This page can't tell what is in effect now.",
}: {
  children: ReactNode;
  over?: ReactNode;
}) {
  return useStopped() ? over : children;
}

/** `children` until the start or the end of a warning, then `over`. */
export function Until({
  children,
  over,
  time,
}: {
  children: ReactNode;
  over: ReactNode;
  time: string | null | undefined;
}) {
  return usePassed(time ? [Date.parse(time)] : []) > 0 ? over : children;
}

/** Beside the end of a warning in a list, once that has passed. */
export function EndPassed({ time }: { time: string | null | undefined }) {
  return (
    <Until
      over={
        <span className="font-semibold">
          This end has passed. Other areas may still be under this warning.
        </span>
      }
      time={time}
    >
      {null}
    </Until>
  );
}

/** The names of these warnings after `words`; past its own time a name moves to the end. */
export function NamesUntil({
  list,
  words,
}: {
  list: readonly { event: string; until: string | null | undefined }[];
  words: string;
}) {
  const timeOf = ({ until }: { until: string | null | undefined }) =>
    until ? Date.parse(until) : Number.NaN;
  const passed = usePassed(list.map(timeOf));
  const isOver = (warning: (typeof list)[number]) => timeOf(warning) <= passed;
  const say = (start: string, named: typeof list) =>
    named.length > 0
      ? `${start}: ${[...new Set(named.map(({ event }) => event))].join(", ")}. `
      : "";
  return (
    say(
      words,
      list.filter((warning) => !isOver(warning))
    ) + say("May still be in effect", list.filter(isOver))
  );
}

/**
 * `children` now, and what the server prepared for each moment at which a part starts or
 * ends. From `unknownFrom` on nothing is prepared: the whole warning stays, below a line that
 * says so (`detailsAtEachChange`).
 */
export function AsPartsChange({
  children,
  later,
  unknownFrom,
}: {
  children: ReactNode;
  later: readonly { from: number; shown: ReactNode }[];
  unknownFrom?: number;
}) {
  const passed = usePassed(later.map(({ from }) => from));
  const unknown = usePassed(unknownFrom === undefined ? [] : [unknownFrom]) > 0;
  if (unknown) {
    return (
      <>
        <p
          className="ui-note border-gm-risk-amber text-body text-gm-text-primary leading-body mb-6 p-4 font-semibold"
          role="status"
        >
          This page can't tell what is in effect now. The warning below is shown
          as it was at the last update.
        </p>
        {children}
      </>
    );
  }
  return later.find(({ from }) => from === passed)?.shown ?? children;
}
