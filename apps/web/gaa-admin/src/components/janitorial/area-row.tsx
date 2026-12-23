import type { JanitorialOverviewArea } from "@barrelsgd/api-client";
import Link from "next/link";
import type { ShiftRun } from "@/lib/janitorial/today";
import {
  areaFacts,
  areaHref,
  countOf,
  lateBy,
  STATUS_LABELS,
} from "@/lib/janitorial/today";
import { AreaMark } from "./area-mark";

/** One area on a shift: sign, name, facts and the word; a tap opens the area. */
export function AreaRow({
  area,
  now,
  place,
  run,
}: {
  area: JanitorialOverviewArea;
  now: string;
  /** The building, where the list holds more than one. */
  place?: string;
  run: ShiftRun;
}) {
  return (
    <Link
      className="hover:bg-muted focus-visible:ring-ring flex min-h-14 items-center gap-3 px-2 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset"
      href={areaHref(area.areaId, run)}
    >
      <AreaMark status={area.status} />
      <span className="min-w-0 flex-1">
        <span className="block font-medium break-words">{area.areaName}</span>
        {place ? <span className="block break-words">{place}</span> : null}
        <span className="block break-words tabular-nums">
          {areaFacts(area, now)}
        </span>
        {area.openProblems > 0 ? (
          <span className="block">
            {countOf(area.openProblems, "open problem", "open problems")}
          </span>
        ) : null}
      </span>
      <span className="shrink-0 text-right font-medium tabular-nums">
        {area.status === "late" && area.minutesLate !== null
          ? `${lateBy(area.minutesLate)} late`
          : STATUS_LABELS[area.status]}
      </span>
    </Link>
  );
}
