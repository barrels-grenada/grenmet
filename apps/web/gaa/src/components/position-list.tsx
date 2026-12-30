"use client";

import { useSyncExternalStore } from "react";
import { FormattedDate } from "@/components/formatted-date";
import { noticeState, watchNotice } from "@/lib/notices";

export interface Position {
  readonly airport: string;
  readonly areas: readonly string[];
  readonly closes: string;
  readonly title: string;
}

/** How many of the positions, sorted by their last day, are over at a moment. */
export function closedCount(
  positions: readonly Pick<Position, "closes">[],
  now: number
): number {
  return positions.filter(
    ({ closes }) => noticeState({ closes }, now) === "closed"
  ).length;
}

const noneInTheBuild = () => 0;

/**
 * The positions that are still open at the reader's own moment, first to close
 * first. The page is built once and read for weeks: each position goes away
 * after its last day in Grenada, by the same clock as a tender. The built page
 * carries them all with that day.
 */
export function PositionList({
  positions,
}: {
  readonly positions: readonly Position[];
}) {
  const byLastDay = [...positions].sort((a, b) =>
    a.closes.localeCompare(b.closes)
  );
  const closed = useSyncExternalStore(
    (onChange) => {
      const stops = positions.map(({ closes }) =>
        watchNotice({ closes }, onChange)
      );
      return () => {
        for (const stop of stops) {
          stop();
        }
      };
    },
    () => closedCount(positions, Date.now()),
    noneInTheBuild
  );
  const open = byLastDay.slice(closed);
  if (open.length === 0) {
    return (
      <p className="max-w-prose leading-relaxed">
        There are no positions on this website at the moment.
      </p>
    );
  }
  return (
    <ul className="divide-gaa-rule divide-y">
      {open.map((position) => (
        <li
          className="py-5 first:pt-0"
          key={`${position.title} ${position.airport}`}
        >
          <h3 className="font-display text-gaa-navy text-xl font-bold">
            {position.title}
          </h3>
          <p className="mt-1">{position.airport}</p>
          <p className="text-gaa-muted mt-0.5 text-sm">
            {position.areas.join(", ")}
          </p>
          <p className="mt-2">
            Closes <FormattedDate date={position.closes} />
          </p>
        </li>
      ))}
    </ul>
  );
}
