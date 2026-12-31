import type {
  AttendanceShiftPublic,
  AttendanceWeekPublic,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import type { Metadata, Route } from "next";
import Link from "next/link";
import {
  CorrectShiftForm,
  RecordShiftForm,
} from "@/components/attendance-forms";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import {
  NotGrantedOrganisation,
  OrganisationPage,
} from "@/components/organisation-page";
import { BackLink } from "@/components/setup-screen";
import { grenadaTime } from "@/lib/approval-time";
import { isLocked, shiftStatus } from "@/lib/attendance-shared";
import { addDays, isDay, localField, today } from "@/lib/grenada-week";
import { loadMyWeek } from "@/lib/hr-attendance";
import { codeLabel, formatRecordDate } from "@/lib/my-record-format";
import { overtimeWords } from "@/lib/roster-rule-words";

export const metadata: Metadata = { title: "My shifts" };

export const dynamic = "force-dynamic";

const LINK_CLASS =
  "inline-flex min-h-11 items-center font-medium underline underline-offset-4";

interface AttendanceProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ day?: string | string[] }>;
}

/**
 * The person's own shifts of one week at `/<orgSlug>/me/attendance`: when they arrived
 * and left, sent shift by shift to their supervisor. `?day=` is any day of the week.
 */
export default async function AttendancePage({
  params,
  searchParams,
}: AttendanceProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "me/attendance");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const asked = (await searchParams).day;
  const day = isDay(asked) ? asked : today();
  const load = await loadMyWeek(accessToken, day);
  if (!load.ok && load.reason === "not-granted") {
    return (
      <OrganisationPage account={gate.account}>
        <NotGrantedOrganisation count={organisations.length} />
      </OrganisationPage>
    );
  }
  const base = `/${organisation.slug}/me/attendance`;
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="My shifts"
      >
        <BackLink href={`/${organisation.slug}/me/timesheets`}>
          Back to my timesheets
        </BackLink>
      </MyScreenHeader>
      <p className="max-w-xl text-sm">
        Record when you arrived and left. Each finished shift goes to your
        supervisor. A night shift belongs to the day it starts.
      </p>
      <form className="flex flex-wrap items-end gap-3" method="get">
        <label className="grid gap-1" htmlFor="week-day">
          Week with this day
          <Input
            className="min-h-11"
            defaultValue={day}
            id="week-day"
            key={day}
            name="day"
            required
            type="date"
          />
        </label>
        <Button className="min-h-11" type="submit" variant="outline">
          Show
        </Button>
        <Link
          className={LINK_CLASS}
          href={`${base}?day=${addDays(day, -7)}` as Route}
        >
          Week before
        </Link>
        <Link
          className={LINK_CLASS}
          href={`${base}?day=${addDays(day, 7)}` as Route}
        >
          Week after
        </Link>
      </form>
      {load.ok ? (
        <Week day={day} orgSlug={organisation.slug} week={load.value} />
      ) : (
        <p role="alert">
          We could not load your shifts just now. Refresh the page to try again.
        </p>
      )}
    </OrganisationPage>
  );
}

function Week({
  day,
  orgSlug,
  week,
}: {
  day: string;
  orgSlug: string;
  week: AttendanceWeekPublic;
}) {
  return (
    <section aria-labelledby="week" className="space-y-4">
      <h2 className="text-lg font-semibold" id="week">
        {formatRecordDate(week.period_start)} to{" "}
        {formatRecordDate(week.period_end)}
      </h2>
      {week.shifts.length === 0 ? (
        <p>
          You have no published shifts this week. Ask your supervisor if one is
          missing.
        </p>
      ) : (
        <>
          <p className="text-sm">
            Approved work: {Number(week.approved_hours)} h. All recorded work:{" "}
            {Number(week.recorded_hours)} h.{" "}
            <a
              className={LINK_CLASS}
              href={`/${orgSlug}/me/attendance/week/${day}/pdf`}
            >
              Download this week (PDF)
            </a>
          </p>
          <ul aria-label="Shifts" className="grid gap-4">
            {week.shifts.map((shift) => (
              <li
                className="space-y-3 rounded-lg border p-4"
                key={shift.roster_assignment_id}
              >
                <Shift orgSlug={orgSlug} shift={shift} />
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function hours(value: string | null | undefined): string {
  return value ? `${Number(value)} h` : "not known";
}

function Shift({
  orgSlug,
  shift,
}: {
  orgSlug: string;
  shift: AttendanceShiftPublic;
}) {
  const locked = isLocked(shift);
  const times = {
    arrival: localField(shift.arrived_at),
    assignmentId: shift.roster_assignment_id,
    breakMinutes: shift.break_minutes ?? 0,
    departure: localField(shift.departed_at),
    notes: shift.notes ?? "",
    revision: shift.revision ?? 0,
    shiftDate: shift.shift_date,
  };
  return (
    <>
      <div className="space-y-1">
        <h3 className="font-semibold">
          {formatRecordDate(shift.shift_date)}, shift {shift.shift_code}
        </h3>
        <p className="text-sm font-medium">{shiftStatus(shift)}</p>
        <p className="text-muted-foreground text-sm">
          Planned {grenadaTime(shift.scheduled_start)} to{" "}
          {grenadaTime(shift.scheduled_end)}.
          {shift.availability && shift.availability !== "SCHEDULED"
            ? ` ${codeLabel(shift.availability)}, approved. What you record here is kept apart from it.`
            : ""}
        </p>
        {shift.arrived_at ? (
          <p className="text-sm">
            {locked
              ? `Arrived ${grenadaTime(shift.arrived_at)}, left ${grenadaTime(shift.departed_at)}, break ${shift.break_minutes ?? 0} minutes. `
              : ""}
            Work: {hours(shift.actual_hours)}. Overtime:{" "}
            {overtimeWords(shift.overtime_bands)}.
          </p>
        ) : null}
      </div>
      <RecordShiftForm locked={locked} orgSlug={orgSlug} shift={times} />
      {locked ? (
        <CorrectShiftForm
          key={times.revision}
          orgSlug={orgSlug}
          shift={times}
        />
      ) : null}
    </>
  );
}
