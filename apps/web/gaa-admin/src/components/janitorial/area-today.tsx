import type { JanitorialOverviewArea } from "@barrelsgd/api-client";
import Link from "next/link";
import { Panel } from "@/app/(admin)/_components/panel";
import { problemsHref } from "@/lib/janitorial/problems";
import type { ShiftRun } from "@/lib/janitorial/today";
import {
  areaFacts,
  buildingHref,
  countOf,
  lateBy,
  STATUS_LABELS,
  shiftTiming,
} from "@/lib/janitorial/today";
import { AreaMark } from "./area-mark";
import { ShiftPeople } from "./shift-people";

/** How the area stands on the shift that runs now, and whom to ask. */
export function AreaToday({
  area,
  buildingId,
  canSeeProblems,
  now,
  run,
}: {
  area: JanitorialOverviewArea;
  buildingId: number;
  canSeeProblems: boolean;
  now: string;
  run: ShiftRun;
}) {
  const problems =
    area.openProblems > 0
      ? countOf(area.openProblems, "open problem", "open problems")
      : "No open problems";
  return (
    <Panel
      action={{ href: buildingHref(buildingId, run), label: "Whole building" }}
      description={`${run.name}, ${shiftTiming(run, now)}`}
      title="Today"
    >
      <div className="space-y-3 text-sm">
        <div className="flex items-start gap-3">
          <AreaMark status={area.status} />
          <div className="min-w-0">
            <p className="font-medium">
              {area.status === "late" && area.minutesLate !== null
                ? `${lateBy(area.minutesLate)} late`
                : STATUS_LABELS[area.status]}
            </p>
            <p className="break-words tabular-nums">{areaFacts(area, now)}</p>
          </div>
        </div>
        <ShiftPeople now={now} people={area.assigned} />
        <p>
          {area.openProblems > 0 && canSeeProblems ? (
            <Link
              className="text-primary focus-visible:ring-ring rounded-sm underline outline-none focus-visible:ring-2"
              href={problemsHref({ status: "open" })}
            >
              {problems}
            </Link>
          ) : (
            problems
          )}
        </p>
      </div>
    </Panel>
  );
}
