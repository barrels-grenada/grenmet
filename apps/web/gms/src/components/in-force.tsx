"use client";

import type { ReactNode } from "react";
import { useSyncExternalStore } from "react";
import type { AlertsResult } from "@/lib/cap-alerts";
import {
  endsOf,
  knownInForce,
  latestPassed,
  onStoppedClock,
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
  return knownInForce(alerts, usePassed(endsOf(alerts)));
}

/** The warnings without those that are over. An empty answer is no all-clear. */
export function useWithoutEnded(alerts: AlertsResult): AlertsResult {
  return withoutEnded(alerts, usePassed(endsOf(alerts)));
}

/** `children` until the end of a warning, then `over`. */
export function UntilEnd({
  children,
  ends,
  over,
}: {
  children: ReactNode;
  ends: string | null | undefined;
  over: ReactNode;
}) {
  return usePassed(ends ? [Date.parse(ends)] : []) > 0 ? over : children;
}

/** `children` now, and what the server prepared for each moment at which a part ends. */
export function AsPartsEnd({
  children,
  later,
}: {
  children: ReactNode;
  later: readonly { from: number; shown: ReactNode }[];
}) {
  const passed = usePassed(later.map(({ from }) => from));
  return later.find(({ from }) => from === passed)?.shown ?? children;
}
