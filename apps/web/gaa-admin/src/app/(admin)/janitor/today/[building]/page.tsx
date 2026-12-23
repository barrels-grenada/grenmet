import type { JanitorialShiftOverview } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { LiveRefresh } from "@/app/(admin)/_components/live-refresh";
import { Panel, PanelEmpty } from "@/app/(admin)/_components/panel";
import { NeedsAccess } from "@/components/access/needs-access";
import { AreaSquares } from "@/components/janitorial/area-mark";
import { AreaRow } from "@/components/janitorial/area-row";
import { JanitorHeader } from "@/components/janitorial/portal";
import { ShiftPeople } from "@/components/janitorial/shift-people";
import { PageRouteTabs } from "@/components/layout/page-tabs";
import {
  getJanitorialAccess,
  getJanitorialCatalogue,
  getJanitorialShiftOverview,
} from "@/db/janitorial/queries";
import { getShiftPatterns } from "@/db/janitorial/today";
import type { AreaStatus, ShiftRun } from "@/lib/janitorial/today";
import {
  buildingHref,
  byUrgency,
  chosenRun,
  cleanersOf,
  countOf,
  dateLine,
  hasNoCleaner,
  plannedAreas,
  shiftsAround,
  shiftTiming,
} from "@/lib/janitorial/today";

export const metadata: Metadata = {
  title: "Cleaning today, one building",
  description: "How each area of one building stands on one shift.",
};

export const dynamic = "force-dynamic";

const GROUPS: { note?: string; statuses: AreaStatus[]; title: string }[] = [
  { statuses: ["late", "missed", "unfinished"], title: "Go here first" },
  {
    note: "Nothing was heard from the cleaner's phone, perhaps for lack of signal. The areas may be clean.",
    statuses: ["unknown"],
    title: "Not known",
  },
  { statuses: ["under_way", "due", "done"], title: "The rest" },
  { statuses: ["not_planned"], title: "Without a cleaner" },
];

export default async function JanitorBuildingTodayPage({
  params,
  searchParams,
}: {
  params: Promise<{ building: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const buildingId = Number((await params).building);
  if (!(Number.isSafeInteger(buildingId) && buildingId > 0)) notFound();
  // Failures propagate to (admin)/error.tsx, which reports them and offers retry.
  const access = await getJanitorialAccess();
  if (!access.canView) {
    return (
      <NeedsAccess
        ask="Ask a Janitorial administrator for a janitorial role. Field staff use the janitor app."
        module="Janitor"
      />
    );
  }
  const now = new Date().toISOString();
  const { buildings, sites } = await getJanitorialCatalogue();
  const building = buildings.find((value) => value.id === buildingId);
  const site = sites.find((value) => value.id === building?.siteId);
  if (!(building && site)) notFound();
  const patterns = await getShiftPatterns(site.code, now);
  const runs = shiftsAround(patterns, now);
  const run = chosenRun(patterns, runs, await searchParams, now);
  const overview = run
    ? await getJanitorialShiftOverview({
        buildingId,
        date: run.workDate,
        shiftPatternId: run.patternId,
      })
    : null;
  const areas = overview ? [...overview.areas].sort(byUrgency) : [];
  const people = overview ? cleanersOf(overview) : [];
  // A link from an earlier day has no tab, so the page names its shift.
  const isAround = runs.some(
    (value) =>
      value.patternId === run?.patternId && value.workDate === run.workDate
  );

  return (
    <div className="space-y-6">
      <JanitorHeader
        actions={<LiveRefresh />}
        crumbs={[{ href: `/janitor?site=${site.code}`, label: "Today" }]}
        title={building.name}
      >
        {dateLine(now)}. {site.name}.
      </JanitorHeader>

      {run && overview ? (
        <>
          <PageRouteTabs
            aria-label="Shift"
            items={runs.map((value) => ({
              href: buildingHref(buildingId, value),
              label: `${value.name}, ${shiftTiming(value, now)}`,
              value: `${value.workDate}-${value.patternId}`,
            }))}
            value={`${run.workDate}-${run.patternId}`}
          />

          <section aria-labelledby="standing" className="space-y-3">
            <h2 className="text-lg font-semibold" id="standing">
              {standing(overview, run)}
            </h2>
            {isAround ? null : (
              <p className="text-sm">
                {run.name}, {shiftTiming(run, now)}.
              </p>
            )}
            <AreaSquares areas={overview.areas} />
          </section>

          <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <div className="space-y-4">
              {GROUPS.map(({ note, statuses, title }) => {
                const shown = areas.filter((area) =>
                  statuses.includes(area.status)
                );
                return shown.length > 0 ? (
                  <Panel
                    description={note}
                    key={title}
                    title={`${title}, ${shown.length}`}
                  >
                    <ul className="divide-border divide-y">
                      {shown.map((area) => (
                        <li key={area.areaId}>
                          <AreaRow area={area} now={now} run={run} />
                        </li>
                      ))}
                    </ul>
                  </Panel>
                ) : null;
              })}
              {areas.length === 0 ? (
                <PanelEmpty>This building has no areas in use.</PanelEmpty>
              ) : null}
            </div>
            <Panel
              description="A scan is a mark from the label, not proof that somebody was there."
              title="On this shift"
            >
              {people.length > 0 ? (
                <ShiftPeople now={now} people={people} />
              ) : (
                <PanelEmpty>Nobody is set for this shift.</PanelEmpty>
              )}
            </Panel>
          </div>
        </>
      ) : (
        <PanelEmpty>No shifts are set up at this airport yet.</PanelEmpty>
      )}
    </div>
  );
}

function standing(overview: JanitorialShiftOverview, run: ShiftRun): string {
  if (hasNoCleaner(overview)) {
    return run.phase === "ended"
      ? "Nobody was set for this shift"
      : "Nobody is set for this shift";
  }
  const planned = plannedAreas(overview);
  return run.phase === "next"
    ? `${countOf(planned, "area", "areas")} to do`
    : `${overview.counts.done} of ${planned} areas done`;
}
