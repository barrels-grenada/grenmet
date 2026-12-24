import {
  AlertTriangle,
  CircleAlert,
  CircleX,
  MessageSquareWarning,
} from "lucide-react";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { LiveRefresh } from "@/app/(admin)/_components/live-refresh";
import { Panel, PanelEmpty } from "@/app/(admin)/_components/panel";
import { NeedsAccess } from "@/components/access/needs-access";
import { AreaLegend } from "@/components/janitorial/area-mark";
import { AreaRow } from "@/components/janitorial/area-row";
import { NewProblems } from "@/components/janitorial/new-problems";
import {
  JanitorHeader,
  Kpi,
  SiteSwitcher,
} from "@/components/janitorial/portal";
import { ShiftCell } from "@/components/janitorial/shift-cell";
import {
  getJanitorialAccess,
  getJanitorialCatalogue,
  getJanitorialProblems,
} from "@/db/janitorial/queries";
import { getBuildingShifts, getShiftPlan } from "@/db/janitorial/today";
import { siteParam } from "@/lib/janitorial/catalogue";
import {
  isPartial,
  newProblems,
  OPEN_PROBLEMS_LIMIT,
  problemCount,
} from "@/lib/janitorial/problems";
import {
  buildingHref,
  byUrgency,
  countOf,
  dateLine,
  hasNoCleaner,
  shiftsAround,
} from "@/lib/janitorial/today";
import { grenadaToday, weekStart } from "@/lib/janitorial/week";

export const metadata: Metadata = {
  title: "Cleaning today",
  description: "What is late, missed or done today, by building and shift.",
};

export const dynamic = "force-dynamic";

const FIRST_SHOWN = 5;

export default async function JanitorTodayPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const site = siteParam((await searchParams).site);
  // Failures propagate to (admin)/error.tsx: no area is shown as done or missed
  // until everything is known.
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
  const [catalogue, plan, problems] = await Promise.all([
    getJanitorialCatalogue(site),
    getShiftPlan(site, now),
    // Only supervisors may read reports; the others get no panel.
    access.canManageShifts
      ? getJanitorialProblems({ limit: OPEN_PROBLEMS_LIMIT, status: "open" })
      : null,
  ]);
  const siteName =
    catalogue.sites.find((value) => value.code === site)?.name ?? site;
  const buildings = catalogue.buildings.filter(
    (building) => building.active && building.areas.some((area) => area.active)
  );
  const runs = shiftsAround(plan, now);
  const byBuilding = await getBuildingShifts(
    buildings.map((building) => building.id),
    runs
  );
  const all = byBuilding.flatMap(({ shifts }) => shifts);
  const late = byBuilding
    .flatMap(({ buildingId, shifts }) =>
      shifts.flatMap(({ overview, run }) =>
        overview.areas
          .filter((area) => area.status === "late")
          .map((area) => ({
            area,
            key: `${run.patternId}-${area.areaId}`,
            place: buildings.find((value) => value.id === buildingId)?.name,
            run,
          }))
      )
    )
    .sort((a, b) => byUrgency(a.area, b.area))
    // Around a change of shift both may name the same area; the longest counts.
    .filter(
      ({ area }, index, sorted) =>
        sorted.findIndex((value) => value.area.areaId === area.areaId) === index
    );
  const count = (key: "missed" | "unknown") =>
    all.reduce((sum, { overview }) => sum + overview.counts[key], 0);
  const gaps = all.filter(
    ({ overview, run }) => run.phase !== "ended" && hasNoCleaner(overview)
  ).length;
  const unknown = count("unknown");
  const reports = problems
    ? newProblems(problems).filter((problem) =>
        catalogue.buildings.some(({ id }) => id === problem.buildingId)
      )
    : null;
  const today = grenadaToday(new Date(now));
  /** The roster of the week that holds a shift's own date. */
  const shiftsHref = (date: string) =>
    `/janitor/shifts?${new URLSearchParams({ site, week: weekStart(date, today) })}` as Route;

  return (
    <div className="space-y-6">
      <JanitorHeader
        actions={
          <>
            <LiveRefresh />
            <SiteSwitcher
              current={site}
              href={(code) => `/janitor?site=${code}`}
            />
          </>
        }
        title="Cleaning today"
      >
        {dateLine(now)}. {siteName}.
      </JanitorHeader>

      {all.length === 0 ? (
        <NothingToShow
          canManageCatalogue={access.canManageCatalogue}
          canManageShifts={access.canManageShifts}
          hasBuildings={buildings.length > 0}
          shiftsHref={shiftsHref(today)}
          site={site}
        />
      ) : (
        <section
          aria-label="Counts"
          className="grid grid-cols-2 gap-3 xl:grid-cols-4"
        >
          <Kpi
            hint={
              unknown > 0
                ? `${unknown} not known: nothing heard from the cleaner`
                : undefined
            }
            icon={CircleAlert}
            label="Areas late"
            value={String(late.length)}
          />
          <Kpi
            hint="On the shift that ended last"
            icon={CircleX}
            label="Areas missed"
            value={String(count("missed"))}
          />
          <Kpi
            hint="Now and next, each building counted"
            icon={AlertTriangle}
            label="Shifts without a cleaner"
            value={String(gaps)}
          />
          {reports ? (
            <Kpi
              icon={MessageSquareWarning}
              label="New problems"
              value={problemCount(reports.length, isPartial(problems ?? []))}
            />
          ) : null}
        </section>
      )}

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="space-y-4 xl:col-start-2">
          {late.length > 0 ? (
            <Panel
              description="Late areas, the longest first."
              title="Go here first"
            >
              <ul className="divide-border divide-y">
                {late.slice(0, FIRST_SHOWN).map(({ area, key, place, run }) => (
                  <li key={key}>
                    <AreaRow area={area} now={now} place={place} run={run} />
                  </li>
                ))}
              </ul>
              {late.length > FIRST_SHOWN ? (
                <p className="pt-2 text-sm">
                  {countOf(
                    late.length - FIRST_SHOWN,
                    "more area",
                    "more areas"
                  )}{" "}
                  late. Open a building to see all of them.
                </p>
              ) : null}
            </Panel>
          ) : null}
          {problems ? (
            <NewProblems
              buildings={catalogue.buildings}
              now={now}
              problems={problems}
            />
          ) : null}
        </div>

        {all.length > 0 ? (
          <Panel
            className="xl:col-start-1 xl:row-start-1"
            description="One square is one area. Open a building to see its areas by name."
            title="Buildings by shift"
          >
            <AreaLegend
              statuses={all
                .filter(({ run }) => run.phase === "now")
                .flatMap(({ overview }) =>
                  overview.areas.map((area) => area.status)
                )}
            />
            <ul className="divide-border divide-y">
              {buildings.map((building) => (
                <li className="space-y-3 py-4 last:pb-0" key={building.id}>
                  <h3 className="text-base font-semibold break-words">
                    <Link
                      className="focus-visible:ring-ring rounded-sm outline-none hover:underline focus-visible:ring-2"
                      href={buildingHref(building.id)}
                    >
                      {building.name}
                    </Link>
                  </h3>
                  <div className="flex flex-col gap-4 lg:flex-row">
                    {byBuilding
                      .find(({ buildingId }) => buildingId === building.id)
                      ?.shifts.map(({ overview, run }) => (
                        <div
                          className={
                            run.phase === "now"
                              ? "min-w-0 lg:flex-[2]"
                              : "min-w-0 lg:flex-1"
                          }
                          key={`${run.patternId}-${run.workDate}`}
                        >
                          <ShiftCell
                            buildingName={building.name}
                            now={now}
                            overview={overview}
                            run={run}
                            shiftsHref={
                              access.canManageShifts
                                ? shiftsHref(run.workDate)
                                : null
                            }
                          />
                        </div>
                      ))}
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
        ) : null}
      </div>
    </div>
  );
}

/** Says which of the two things is missing before a day can be shown. */
function NothingToShow({
  canManageCatalogue,
  canManageShifts,
  hasBuildings,
  shiftsHref,
  site,
}: {
  canManageCatalogue: boolean;
  canManageShifts: boolean;
  hasBuildings: boolean;
  shiftsHref: Route;
  site: string;
}) {
  if (hasBuildings) {
    return (
      <PanelEmpty>
        No shifts are set up at this airport yet.{" "}
        {canManageShifts ? (
          <Link className="text-primary underline" href={shiftsHref}>
            Add the first shift
          </Link>
        ) : null}
      </PanelEmpty>
    );
  }
  return (
    <PanelEmpty>
      No buildings with areas for you at this airport yet.{" "}
      {canManageCatalogue ? (
        <Link
          className="text-primary underline"
          href={`/janitor/setup?site=${site}`}
        >
          Add them in Setup
        </Link>
      ) : null}
    </PanelEmpty>
  );
}
