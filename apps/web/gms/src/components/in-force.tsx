"use client";

import type { ReactNode } from "react";
import { useSyncExternalStore } from "react";
import type { AlertsResult } from "@/lib/cap-alerts";
import {
  endsOf,
  knownInForce,
  latestPassed,
  onStoppedClock,
  startsOf,
  withoutEnded,
} from "@/lib/stopped-clock";

/*
 * A page that gets no answer keeps its last warnings under a notice (`KeepCurrent`).
 * These take care that a warning whose own end has passed isn't shown as in force then.
 * While the site answers they change nothing.
 */

/** The latest of these times that the page has passed without an answer; 0 for none. */
export const usePassed = (times: readonly number[]) =>
  useSyncExternalStore(
    onStoppedClock,
    () => latestPassed(times),
    () => 0
  );

/** The warnings as a status in words may name them; see `knownInForce`. */
export function useInForce(alerts: AlertsResult): AlertsResult {
  return knownInForce(
    alerts,
    usePassed([...endsOf(alerts), ...startsOf(alerts)])
  );
}

/** The warnings without those that are over. An empty answer is no all-clear. */
export function useWithoutEnded(alerts: AlertsResult): AlertsResult {
  return withoutEnded(alerts, usePassed(endsOf(alerts)));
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

/** The names of these warnings after `words`, each until its own time. */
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
  const left = list.filter((warning) => !(timeOf(warning) <= passed));
  if (left.length === 0) return null;
  const names = new Set(left.map(({ event }) => event));
  return `${words}: ${[...names].join(", ")}. `;
}

/** `children` now, and what the server prepared for each moment at which a part starts or ends. */
export function AsPartsChange({
  children,
  later,
}: {
  children: ReactNode;
  later: readonly { from: number; shown: ReactNode }[];
}) {
  const passed = usePassed(later.map(({ from }) => from));
  return later.find(({ from }) => from === passed)?.shown ?? children;
}
