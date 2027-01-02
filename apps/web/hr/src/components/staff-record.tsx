import type {
  DepartmentSetup,
  GradeSetup,
  StaffRecord,
} from "@barrelsgd/api-client";
import type { Route } from "next";
import Link from "next/link";
import type { EmploymentEdits } from "@/components/staff-edit";
import { StaffEdit } from "@/components/staff-edit";
import {
  getStaffStatus,
  hasHrDetails,
  StaffStatusNotice,
} from "@/components/staff-status";
import type { StaffRecordLoad } from "@/lib/hr-staff";
import {
  employmentTypeLabel,
  formatRecordDate,
  NOT_SET,
} from "@/lib/my-record-format";

interface StaffRecordDetails {
  departments: DepartmentSetup[];
  edits?: EmploymentEdits;
  grades: GradeSetup[];
  /** Offer the roles of the person's job (`jobRolesOffered`). */
  jobRoles?: boolean;
  orgSlug: string;
  /** Offer the person's roles and access page (superusers). */
  roleAccess?: boolean;
  standalone?: boolean;
  today: string;
}

export function StaffRecordBody({
  load,
  ...details
}: StaffRecordDetails & { load: StaffRecordLoad }) {
  if (load.ok) {
    return (
      <RecordDetails
        key={load.record.user_id}
        member={load.record}
        {...details}
      />
    );
  }

  return <StaffRecordProblem orgSlug={details.orgSlug} reason={load.reason} />;
}

/** Why no record is shown. A foreign person and an unknown one read the same. */
export function StaffRecordProblem({
  orgSlug,
  reason,
}: {
  orgSlug: string;
  reason: Exclude<StaffRecordLoad, { ok: true }>["reason"];
}) {
  if (reason === "not-admin") {
    return (
      <p className="text-muted-foreground">
        Staff records are for HR administrators of this organisation. If you
        need to see one, ask your organisation&apos;s HR administrator.
      </p>
    );
  }

  if (reason === "unavailable") {
    return (
      <p className="text-muted-foreground" role="alert">
        We could not load this staff record just now. Refresh the page to try
        again.
      </p>
    );
  }

  return (
    <section aria-labelledby="missing-heading" className="flex flex-col gap-2">
      <h2 className="text-lg font-semibold" id="missing-heading">
        No staff record found
      </h2>
      <p className="text-muted-foreground">
        This link does not match a staff record in this organisation.
      </p>
      <Link
        className="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline"
        href={`/${orgSlug}/staff` as Route}
      >
        Back to the staff list
      </Link>
    </section>
  );
}

function RecordDetails({
  departments,
  grades,
  edits,
  jobRoles,
  member,
  orgSlug,
  roleAccess,
  standalone,
  today,
}: StaffRecordDetails & { member: StaffRecord }) {
  const NameHeading = standalone ? "h1" : "h2";
  const SectionHeading = standalone ? "h2" : "h3";
  const subtitle = [member.department_name, member.grade_label]
    .filter(Boolean)
    .join(", ");
  const access = member.registration_pending ? "Awaiting approval" : "Approved";

  return (
    <article
      aria-labelledby="staff-record-name"
      className="relative flex min-w-0 flex-col gap-5"
    >
      <div>
        <header className="min-h-11 pe-24">
          <NameHeading
            className="text-2xl font-semibold tracking-tight wrap-anywhere"
            id="staff-record-name"
          >
            {member.name}
          </NameHeading>
          {subtitle ? (
            <p className="text-muted-foreground wrap-anywhere">{subtitle}</p>
          ) : null}
        </header>
        <LastDay day={member.end_date} today={today} />
        <StaffEdit
          departments={departments}
          edits={edits}
          grades={grades}
          member={member}
          orgSlug={orgSlug}
          today={today}
        />
      </div>
      <StaffStatusNotice status={getStaffStatus(member, today)} />
      <section>
        <SectionHeading className="mb-1 font-semibold">Job</SectionHeading>
        <dl>
          <StaffFact
            label="Department"
            value={member.department_name ?? NOT_SET}
          />
          <StaffFact label="Grade" value={member.grade_label ?? NOT_SET} />
          <StaffFact label="Supervisor" value={supervisorValue(member)} />
          <StaffFact
            label="Employment"
            value={employmentTypeLabel(member.employment_type)}
          />
          <StaffFact label="Started" value={dateValue(member.start_date)} />
          <StaffFact
            label="Employee number"
            value={member.employee_number ?? NOT_SET}
          />
        </dl>
        <Link
          className="me-6 inline-flex min-h-11 items-center font-medium underline underline-offset-4"
          href={`/${orgSlug}/staff/${member.user_id}/manage` as Route}
          prefetch={false}
        >
          {member.registration_pending
            ? "Approve staff access"
            : "Supervisor and staff access"}
        </Link>
        {roleAccess && !member.registration_pending ? (
          <Link
            className="me-6 inline-flex min-h-11 items-center font-medium underline underline-offset-4"
            href={`/${orgSlug}/staff/${member.user_id}/access` as Route}
            prefetch={false}
          >
            Roles and access
          </Link>
        ) : null}
        {jobRoles && !member.registration_pending ? (
          <Link
            className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
            href={`/${orgSlug}/staff/${member.user_id}/roles` as Route}
          >
            Roles for this job
          </Link>
        ) : null}
      </section>
      <section>
        <SectionHeading className="mb-1 font-semibold">Account</SectionHeading>
        <dl>
          <StaffFact label="Email" value={member.email} />
          {member.status === "inactive" ? null : (
            <StaffFact label="Staff access" value={access} />
          )}
        </dl>
      </section>
      <details>
        <summary className="focus-visible:outline-ring min-h-11 cursor-pointer rounded-sm py-3 text-sm font-medium focus-visible:outline-2">
          More details
        </summary>
        <dl>
          <StaffFact label="Staff number" value={member.number || NOT_SET} />
          <StaffFact
            label="Employment status"
            value={employmentStatusLabel(member.employment_status)}
          />
          <StaffFact
            label="Last day of employment"
            value={dateValue(member.end_date)}
          />
          <StaffFact
            label="Continuous service date"
            value={dateValue(member.continuous_service_date)}
          />
          <StaffFact
            label="Probation end date"
            value={dateValue(member.probation_end_date)}
          />
          <StaffFact
            label="Probation completed"
            value={dateValue(member.probation_completed_date)}
          />
          <StaffFact
            label="Service details source"
            value={member.service_details_source ?? NOT_SET}
          />
          <StaffFact
            label="Account"
            value={member.account_active ? "Enabled" : "Disabled"}
          />
          <StaffFact
            label="Email verification"
            value={member.email_verified ? "Confirmed" : "Pending"}
          />
          <StaffFact
            label="HR details"
            value={
              member.employment_ready || hasHrDetails(member)
                ? "Ready"
                : "Incomplete"
            }
          />
        </dl>
      </details>
    </article>
  );
}

function StaffFact({ label, value }: { label: string; value: string }) {
  return (
    <div className="border-border grid grid-cols-[2fr_3fr] gap-2 border-b py-2.5 text-sm">
      <dt className="text-muted-foreground wrap-anywhere">{label}</dt>
      <dd className="font-medium wrap-anywhere">{value}</dd>
    </div>
  );
}

function dateValue(value: string | null | undefined): string {
  return value ? formatRecordDate(value) : NOT_SET;
}

const EMPLOYMENT_STATUS = {
  ACTIVE: "Active",
  INACTIVE: "Inactive",
  TERMINATED: "Ended",
};

function employmentStatusLabel(
  status: StaffRecord["employment_status"]
): string {
  return status ? (EMPLOYMENT_STATUS[status] ?? "Not recognised") : NOT_SET;
}

function supervisorValue(member: StaffRecord): string {
  if (!member.supervisor_id) return NOT_SET;
  return member.supervisor_name ?? "set (not on this staff list)";
}

function LastDay({
  day,
  today,
}: {
  day: StaffRecord["end_date"];
  today: string;
}) {
  if (!day) return null;
  return (
    <p className="mt-2 font-semibold">
      Last day of employment {day < today ? "was" : "is"}{" "}
      {formatRecordDate(day)}.
    </p>
  );
}
