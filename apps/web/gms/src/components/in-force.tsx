"use client";

import type { ReactNode } from "react";
import { createContext, useContext, useSyncExternalStore } from "react";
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

/**
 * The latest of these times that the page has passed without an answer; 0 for none. Take
 * `usePassed` before words that say something is over, and `useMaybePassed`, which also
 * believes the phone's own clock, before words that say less than that.
 */
export const usePassed = (times: readonly number[]) =>
  useSyncExternalStore(
    onStoppedClock,
    () => latestPassed(times, "surely"),
    () => 0
  );
export const useMaybePassed = (times: readonly number[]) =>
  useSyncExternalStore(
    onStoppedClock,
    () => latestPassed(times, "possibly"),
    () => 0
  );

/** Whether the page gets no answer. */
export const useStopped = () =>
  useSyncExternalStore(onStoppedClock, isStopped, () => false);

/** The warnings as a status in words may name them; see `knownInForce`. */
export function useInForce(alerts: AlertsResult): AlertsResult {
  const times = [...endsOf(alerts), ...startsOf(alerts)];
  const surely = usePassed(times);
  const possibly = useMaybePassed(times);
  return useStopped() ? knownInForce(alerts, surely, possibly) : alerts;
}

/** The warnings without those whose shown end may have passed. An empty answer is no all-clear. */
export function useWithoutEnded(alerts: AlertsResult): AlertsResult {
  return withoutEnded(alerts, useMaybePassed(endsOf(alerts)));
}

const CANT_TELL = "This page can't tell what is in effect now.";
/** Why the page can't tell whether a part is in effect now; null while it can. */
const PartStatusUnknown = createContext<string | null>(null);

/** Words that claim a part is in effect now. */
export function WhilePartStatusKnown({ children }: { children: ReactNode }) {
  return useContext(PartStatusUnknown) === null ? children : null;
}

/** The line that says so, for a page that chooses its place (`noteInside`). */
export function PartStatusNote() {
  const note = useContext(PartStatusUnknown);
  return note === null ? null : (
    <p
      className="ui-note border-gm-risk-amber text-body text-gm-text-primary leading-body mb-6 p-4 font-semibold"
      role="status"
    >
      {note}
    </p>
  );
}

/**
 * Put this around any words that say there is nothing in effect, or all is clear. A page
 * that gets no answer can't know that, also when nothing on it starts or ends.
 */
export function WhileKnown({
  children,
  over = CANT_TELL,
}: {
  children: ReactNode;
  over?: ReactNode;
}) {
  return useStopped() ? over : children;
}

/** `children` until the start or the end of a warning has surely passed, then `over`. */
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

/** The same as soon as it may have passed: for `over` that holds before that time, too. */
export function UntilMaybe({
  children,
  over,
  time,
}: Parameters<typeof Until>[0]) {
  return useMaybePassed(time ? [Date.parse(time)] : []) > 0 ? over : children;
}

/** Beside the end of a warning in a list, once that has passed or may have. */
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
      <UntilMaybe
        over={<span className="font-semibold">{CANT_TELL}</span>}
        time={time}
      >
        {null}
      </UntilMaybe>
    </Until>
  );
}

/** The names of these warnings after `words`; once its own time may have passed, a name moves to the end. */
export function NamesUntil({
  list,
  words,
}: {
  list: readonly { event: string; until: string | null | undefined }[];
  words: string;
}) {
  const timeOf = ({ until }: { until: string | null | undefined }) =>
    until ? Date.parse(until) : Number.NaN;
  const passed = useMaybePassed(list.map(timeOf));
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
 * says so (`detailsAtEachChange`). The same while the next moment has passed only by the
 * phone's own clock: nothing is called over, and nothing is taken away.
 */
export function AsPartsChange({
  children,
  later,
  noteInside = false,
  unknownFrom,
}: {
  children: ReactNode;
  later: readonly { from: number; shown: ReactNode }[];
  /** The children place `PartStatusNote` themselves, or it would split a page's header. */
  noteInside?: boolean;
  unknownFrom?: number;
}) {
  const times = later.map(({ from }) => from);
  const passed = usePassed(times);
  const maybe = useMaybePassed(
    unknownFrom === undefined ? times : [unknownFrom]
  );
  const shown = later.find(({ from }) => from === passed)?.shown ?? children;
  const asRead =
    passed > 0
      ? ""
      : " The warning below is shown as it was at the last update.";
  return (
    <PartStatusUnknown.Provider
      value={maybe > passed ? `${CANT_TELL}${asRead}` : null}
    >
      {noteInside ? null : <PartStatusNote />}
      {shown}
    </PartStatusUnknown.Provider>
  );
}
