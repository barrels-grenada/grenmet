import type {
  JanitorialShiftOverview,
  JanitorialShiftPattern,
} from "@barrelsgd/api-client";
import { pooled } from "@/lib/janitorial/pooled";
import type { ShiftRun } from "@/lib/janitorial/today";
import { grenadaToday } from "@/lib/janitorial/week";
import { getJanitorialShiftBoard, getJanitorialShiftOverview } from "./queries";

/** The shifts an airport works in; the roster itself is not used here. */
export async function getShiftPatterns(
  site: string,
  now: string
): Promise<JanitorialShiftPattern[]> {
  const today = grenadaToday(new Date(now));
  return (await getJanitorialShiftBoard(site, today, today)).patterns;
}

export interface BuildingShifts {
  buildingId: number;
  shifts: { overview: JanitorialShiftOverview; run: ShiftRun }[];
}

// The API answers for one building and one shift at a time.
const AT_ONCE = 8;

/** Every building on every one of these shifts, or nothing when one read fails. */
export async function getBuildingShifts(
  buildingIds: number[],
  runs: ShiftRun[]
): Promise<BuildingShifts[]> {
  const reads = buildingIds.flatMap((buildingId) =>
    runs.map((run) => ({ buildingId, run }))
  );
  const overviews = await pooled(reads, AT_ONCE, ({ buildingId, run }) =>
    getJanitorialShiftOverview({
      buildingId,
      date: run.workDate,
      shiftPatternId: run.patternId,
    })
  );
  const read = reads.map((entry, index) => ({
    ...entry,
    overview: overviews[index],
  }));
  return buildingIds.map((buildingId) => ({
    buildingId,
    shifts: read.flatMap(({ buildingId: id, overview, run }) =>
      id === buildingId && overview ? [{ overview, run }] : []
    ),
  }));
}
