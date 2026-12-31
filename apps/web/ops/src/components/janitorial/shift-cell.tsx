import type { JanitorialShiftOverview } from "@barrelsgd/api-client";
import { TriangleAlert } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import type { AreaStatus, ShiftRun } from "@/lib/janitorial/today";
import {
  buildingHref,
  cleanersOf,
  countOf,
  hasNoCleaner,
  personName,
  plannedAreas,
  shiftTiming,
  shortList,
} from "@/lib/janitorial/today";
import { AreaSquares } from "./area-mark";

// What went wrong or is open, in the order a supervisor acts on it.
const NAMED: [AreaStatus, string][] = [
  ["late", "Late"],
  ["missed", "Missed"],
  ["unfinished", "Not finished"],
  ["unknown", "Not known"],
];

/** How one building stands on one shift, in words; squares for a running shift. */
export function ShiftCell({
  buildingName,
  now,
  overview,
  run,
  shiftsHref,
}: {
  buildingName: string;
  now: string;
  overview: JanitorialShiftOverview;
  run: ShiftRun;
  /** Where a cleaner is put on a shift; null for who may not do that. */
  shiftsHref: Route | null;
}) {
  const names = NAMED.map(([status, word]) => ({
    areas: overview.areas
      .filter((area) => area.status === status)
      .map((area) => area.areaName),
    word,
  })).filter((entry) => entry.areas.length > 0);
  const { notPlanned } = overview.counts;
  const cleaners = cleanersOf(overview).map(personName);

  return (
    <div className="space-y-2 text-sm">
      <h4 className="text-muted-foreground text-xs font-medium">
        {run.name}, {shiftTiming(run, now)}
      </h4>
      {hasNoCleaner(overview) ? (
        <NoCleaner
          href={run.phase === "ended" ? null : shiftsHref}
          text={run.phase === "ended" ? "No cleaner was set" : "No cleaner yet"}
          where={`${buildingName}, ${run.name}`}
        />
      ) : (
        <>
          {run.phase === "now" ? <AreaSquares areas={overview.areas} /> : null}
          <p>
            <Link
              className="focus-visible:ring-ring rounded-sm font-medium outline-none hover:underline focus-visible:ring-2"
              href={buildingHref(overview.buildingId, run)}
            >
              {run.phase === "next"
                ? `${countOf(overview.cleanersRostered, "cleaner", "cleaners")} set`
                : `${overview.counts.done} of ${plannedAreas(overview)} done`}
              <span className="sr-only">
                , {buildingName}, {run.name}
              </span>
            </Link>
          </p>
          {run.phase === "next" ? null : (
            <>
              {names.map(({ areas, word }) => (
                <p className="break-words" key={word}>
                  {word}: {shortList(areas)}
                </p>
              ))}
              {run.phase === "now" && names.length === 0 ? (
                <p>On time</p>
              ) : null}
            </>
          )}
          {notPlanned > 0 ? (
            <p>{countOf(notPlanned, "area has", "areas have")} no cleaner</p>
          ) : null}
          {run.phase === "now" && cleaners.length > 0 ? (
            <p className="text-muted-foreground break-words">
              {shortList(cleaners)}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

function NoCleaner({
  href,
  text,
  where,
}: {
  href: Route | null;
  text: string;
  where: string;
}) {
  return (
    <>
      <p className="flex items-center gap-1.5 font-medium">
        <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
        {text}
      </p>
      {href ? (
        <Link
          className="text-primary focus-visible:ring-ring inline-flex min-h-11 items-center rounded-sm underline outline-none focus-visible:ring-2 lg:min-h-6"
          href={href}
        >
          Put a cleaner on
          <span className="sr-only">, {where}</span>
        </Link>
      ) : null}
    </>
  );
}
