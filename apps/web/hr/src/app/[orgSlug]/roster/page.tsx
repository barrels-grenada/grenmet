import type {
  DepartmentPublic,
  RosterCalendarEntry,
  RosterPeriodPublic,
} from "@barrelsgd/api-client";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { DoneMessage } from "@/components/done-message";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { RosterEdit, RosterMove } from "@/components/roster-edit";
import { RosterGrid } from "@/components/roster-grid";
import {
  loadMyRoster,
  loadRosterDepartments,
  loadRosterPeriods,
  loadRosterWindow,
} from "@/lib/hr-roster";
import { loadAssignableShifts, loadRosterPeople } from "@/lib/hr-roster-edit";
import { formatRecordDate } from "@/lib/my-record-format";
import type { QueryValue } from "@/lib/page-query";
import { first, hrefWith } from "@/lib/page-query";
import {
  addDays,
  cappedWindow,
  dayHeading,
  pickPeriod,
  shiftTimes,
  todayInGrenada,
} from "@/lib/roster-format";

export const metadata: Metadata = {
  title: "Roster",
};

export const dynamic = "force-dynamic";

/** How many days of the person's own shifts to list. */
const OWN_ROSTER_DAYS = 28;

const DONE: Record<string, string | undefined> = {
  created: "Roster started. It is a draft: put people on it, then publish it.",
  held: "Imported as a draft. It is not published, because it breaks roster rules. Look at it and publish it below.",
  imported: "Imported.",
  published: "Imported and published. Staff on it are told.",
};

interface RosterProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{
    department?: string;
    done?: QueryValue;
    period?: string;
  }>;
}

const PERIOD_STATUS: Record<string, string> = {
  DRAFT: "Draft",
  PUBLISHED: "Published",
  CLOSED: "Closed",
};

const LINK_CLASS =
  "inline-flex min-h-11 items-center rounded-md border px-3 text-sm font-medium underline-offset-4 hover:underline";
const CURRENT_LINK_CLASS = `${LINK_CLASS} bg-primary text-primary-foreground`;

/**
 * The roster at `/<orgSlug>/roster`, read only (#3844). The slug is checked
 * against the person's own organisations first. FastAPI then decides which
 * departments and periods they may see (assignment scope SELF, DEPARTMENT or
 * ALL; drafts only for roster managers). A person without roster viewing sees
 * their own upcoming shifts instead. Department and period are plain query
 * links, so the page works with scripts off. Editing, publishing and closing
 * (#3845) are forms with Server Actions under the grid; FastAPI decides who may.
 */
export default async function RosterPage({
  params,
  searchParams,
}: RosterProps) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const gate = await openMyScreen(orgSlug, "roster");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const today = todayInGrenada();

  const header = (
    <MyScreenHeader
      count={organisations.length}
      organisationName={organisation.name}
      title="Roster"
    />
  );
  const departments = await loadRosterDepartments(accessToken, organisation.id);

  if (!departments.ok && departments.reason === "unavailable") {
    return (
      <OrganisationPage account={gate.account}>
        {header}
        <p className="text-muted-foreground" role="alert">
          We could not load the roster just now. Refresh the page to try again.
        </p>
      </OrganisationPage>
    );
  }

  if (!departments.ok || departments.value.length === 0) {
    const own = await loadMyRoster(accessToken, {
      start: today,
      end: addDays(today, OWN_ROSTER_DAYS - 1),
    });
    return (
      <OrganisationPage account={gate.account}>
        {header}
        <p className="text-muted-foreground text-sm">
          {departments.ok
            ? "No departments are in your roster scope for this organisation."
            : "Your access does not include the department roster."}{" "}
          Your own upcoming shifts are shown below.
        </p>
        <OwnShifts load={own} />
      </OrganisationPage>
    );
  }

  const department =
    departments.value.find((candidate) => candidate.id === query.department) ??
    departments.value[0];
  if (!department) {
    return null;
  }
  const periods = await loadRosterPeriods(accessToken, department.id);
  const done = DONE[first(query.done) ?? ""];

  return (
    <OrganisationPage account={gate.account}>
      {header}
      {done ? <DoneMessage>{done}</DoneMessage> : null}
      <DepartmentLinks
        current={department}
        departments={departments.value}
        orgSlug={organisation.slug}
      />
      <section aria-labelledby="roster-heading" className="space-y-4">
        <h2 className="text-lg font-semibold" id="roster-heading">
          {department.name}
        </h2>
        {periods.ok && periods.value.callerActions.includes("edit") ? (
          <Link
            className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4"
            href={hrefWith(`/${organisation.slug}/roster/new`, {
              department: department.id,
            })}
          >
            Start or import a roster
          </Link>
        ) : null}
        {periods.ok ? (
          await periodView({
            accessToken,
            department,
            orgSlug: organisation.slug,
            callerActions: periods.value.callerActions,
            periods: periods.value.periods,
            requestedPeriod: query.period,
            today,
          })
        ) : (
          <p className="text-muted-foreground" role="alert">
            {periods.reason === "not-granted"
              ? "Your access does not include this department's roster."
              : "We could not load the roster periods just now. Refresh the page to try again."}
          </p>
        )}
      </section>
    </OrganisationPage>
  );
}

function rosterHref(orgSlug: string, department: string, period?: string) {
  const params = new URLSearchParams({ department });
  if (period) {
    params.set("period", period);
  }
  return `/${orgSlug}/roster?${params}` as Route;
}

function DepartmentLinks({
  current,
  departments,
  orgSlug,
}: {
  current: DepartmentPublic;
  departments: DepartmentPublic[];
  orgSlug: string;
}) {
  if (departments.length < 2) {
    return null;
  }
  return (
    <nav aria-label="Departments" className="flex flex-wrap gap-2">
      {departments.map((department) => (
        <Link
          aria-current={department.id === current.id ? "page" : undefined}
          className={
            department.id === current.id ? CURRENT_LINK_CLASS : LINK_CLASS
          }
          href={rosterHref(orgSlug, department.id)}
          key={department.id}
        >
          {department.name}
        </Link>
      ))}
    </nav>
  );
}

async function periodView({
  accessToken,
  callerActions,
  department,
  orgSlug,
  periods,
  requestedPeriod,
  today,
}: {
  accessToken: string;
  callerActions: string[];
  department: DepartmentPublic;
  orgSlug: string;
  periods: RosterPeriodPublic[];
  requestedPeriod: string | undefined;
  today: string;
}) {
  const period = pickPeriod(periods, requestedPeriod, today);
  if (!period) {
    return <p className="text-muted-foreground">No roster periods yet.</p>;
  }
  const window = cappedWindow(period.period_start, period.period_end);
  const shifts = await loadRosterWindow(accessToken, {
    departmentId: department.id,
    start: window.start,
    end: window.end,
  });
  const changes = await periodChanges({
    accessToken,
    callerActions,
    department,
    orgSlug,
    period,
  });
  const range = `${formatRecordDate(period.period_start)} to ${formatRecordDate(period.period_end)}`;

  return (
    <>
      <nav aria-label="Roster periods" className="flex flex-wrap gap-2">
        {periods.map((candidate) => (
          <Link
            aria-current={candidate.id === period.id ? "page" : undefined}
            className={
              candidate.id === period.id ? CURRENT_LINK_CLASS : LINK_CLASS
            }
            href={rosterHref(orgSlug, department.id, candidate.id)}
            key={candidate.id}
          >
            {dayHeading(candidate.period_start).day} to{" "}
            {dayHeading(candidate.period_end).day}
            <span className="text-muted-foreground ml-2 text-xs font-normal">
              {PERIOD_STATUS[candidate.status] ?? candidate.status}
            </span>
          </Link>
        ))}
      </nav>
      {window.capped ? (
        <p className="text-muted-foreground text-sm">
          This period is longer than the roster view can show at once, so only
          its first {window.start} to {window.end} are listed.
        </p>
      ) : null}
      <ShiftsBody
        caption={`${department.name} roster, ${range}`}
        load={shifts}
        window={window}
      />
      {changes}
    </>
  );
}

/**
 * Edit, publish and close controls for one period. A control shows when the
 * period's status allows it (`allowed_actions`) and the person holds its key in
 * this department (`callerActions` from the periods read, #3869): `roster.manage`
 * to edit, `roster.period.publish`, `roster.period.close`. FastAPI still checks
 * every write. The edit form also needs the shift list, which only a
 * `roster.manage` holder can read.
 */
async function periodChanges({
  accessToken,
  callerActions,
  department,
  orgSlug,
  period,
}: {
  accessToken: string;
  callerActions: string[];
  department: DepartmentPublic;
  orgSlug: string;
  period: RosterPeriodPublic;
}) {
  const allowed = (action: string) =>
    (period.allowed_actions ?? []).includes(action) &&
    callerActions.includes(action);
  const canEdit = allowed("edit");
  const canPublish = allowed("publish");
  const canClose = allowed("close");
  if (!(canEdit || canPublish || canClose)) {
    return null;
  }
  const scope = {
    departmentId: department.id,
    orgSlug,
    periodId: period.id,
  };
  const shifts = canEdit ? await loadAssignableShifts(accessToken) : null;
  const people = shifts?.ok
    ? await loadRosterPeople(accessToken, department.id)
    : null;
  return (
    <section aria-labelledby="roster-changes" className="space-y-4">
      <h3 className="text-base font-semibold" id="roster-changes">
        Change this roster
      </h3>
      {shifts?.ok && people?.ok ? (
        <RosterEdit
          people={people.value}
          periodEnd={period.period_end}
          periodStart={period.period_start}
          scope={scope}
          shifts={shifts.value}
        />
      ) : null}
      {shifts && !shifts.ok && shifts.reason === "unavailable" ? (
        <p className="text-muted-foreground text-sm" role="alert">
          We could not check whether you can change this roster. Refresh the
          page to try again.
        </p>
      ) : null}
      {people && !people.ok ? (
        <p className="text-muted-foreground text-sm" role="alert">
          We could not load the department's people. Refresh the page to try
          again.
        </p>
      ) : null}
      {canPublish ? <RosterMove move="publish" scope={scope} /> : null}
      {canClose ? <RosterMove move="close" scope={scope} /> : null}
    </section>
  );
}

function OwnShifts({
  load,
}: {
  load: Awaited<ReturnType<typeof loadMyRoster>>;
}) {
  return (
    <section aria-labelledby="own-shifts-heading" className="space-y-3">
      <h2 className="text-lg font-semibold" id="own-shifts-heading">
        My shifts
      </h2>
      {load.ok ? (
        <OwnShiftList shifts={load.value} />
      ) : (
        <p className="text-muted-foreground" role="alert">
          We could not load your shifts just now. Refresh the page to try again.
        </p>
      )}
    </section>
  );
}

function OwnShiftList({ shifts }: { shifts: RosterCalendarEntry[] }) {
  if (shifts.length === 0) {
    return (
      <p className="text-muted-foreground">No upcoming shifts on the roster.</p>
    );
  }
  return (
    <ul
      aria-label="My upcoming shifts"
      className="divide-border divide-y rounded-lg border"
    >
      {shifts.map((shift) => (
        <li
          className="flex flex-col gap-1 px-4 py-3 text-sm sm:flex-row sm:justify-between"
          key={`${shift.assignment_date}-${shift.shift_code}`}
        >
          <span className="font-medium">
            {formatRecordDate(shift.assignment_date)}
          </span>
          <span>
            {shift.label} ({shift.shift_code})
            {shift.category === "WORK" ? `, ${shiftTimes(shift)}` : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

function ShiftsBody({
  caption,
  load,
  window,
}: {
  caption: string;
  load: Awaited<ReturnType<typeof loadRosterWindow>>;
  window: { start: string; end: string };
}) {
  if (!load.ok) {
    return (
      <p className="text-muted-foreground" role="alert">
        {load.reason === "not-granted"
          ? "Your access does not include this department's roster."
          : "We could not load this roster just now. Refresh the page to try again."}
      </p>
    );
  }
  if (load.value.length === 0) {
    return (
      <p className="text-muted-foreground">No shifts in this period yet.</p>
    );
  }
  return (
    <RosterGrid
      caption={caption}
      end={window.end}
      entries={load.value}
      start={window.start}
    />
  );
}
