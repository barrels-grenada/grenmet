import type {
  DepartmentSetup,
  GradeSetup,
  StaffRecord,
} from "@barrelsgd/api-client";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { NoAccess } from "@/components/no-access";
import {
  AllOrganisationsLink,
  NotGrantedOrganisation,
  OrganisationPage,
} from "@/components/organisation-page";
import { StaffEdit } from "@/components/staff-edit";
import { StaffFact, StaffStatusBadge } from "@/components/staff-status";
import { loadSetupDepartments } from "@/lib/hr-setup";
import type { StaffRecordLoad } from "@/lib/hr-staff";
import { loadOrganisationGrades, loadStaffRecord } from "@/lib/hr-staff";
import {
  employmentTypeLabel,
  formatRecordDate,
  NOT_SET,
} from "@/lib/my-record-format";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = {
  title: "Staff record",
};

export const dynamic = "force-dynamic";

interface StaffRecordProps {
  params: Promise<{ orgSlug: string; userId: string }>;
}

/**
 * One staff record for HR administrators, at `/<orgSlug>/staff/<userId>`. The
 * slug is checked against the person's own organisation list first. The record
 * comes from `GET /hr/org/staff/{userId}` for that organisation, which the API
 * only answers for people holding `hr.staff.read` organisation-wide there; a
 * foreign or unknown id gets the same "not found". Edits (status, department
 * and grade) are Server Actions in `actions.ts`; the API decides who may.
 */
export default async function StaffRecordPage({ params }: StaffRecordProps) {
  const { orgSlug, userId } = await params;
  const session = await requireSession(`/${orgSlug}/staff/${userId}`);
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);

  if (access.state === "unavailable") {
    return (
      <OrganisationPage>
        <p className="text-muted-foreground" role="alert">
          We could not load this organisation just now. Refresh the page to try
          again.
        </p>
      </OrganisationPage>
    );
  }

  if (access.state === "no-access") {
    return (
      <OrganisationPage>
        <NoAccess />
      </OrganisationPage>
    );
  }

  if (access.state === "not-granted") {
    return (
      <OrganisationPage>
        <NotGrantedOrganisation count={access.organisations.length} />
      </OrganisationPage>
    );
  }

  const { organisation, organisations } = access;
  const load = await loadStaffRecord(
    session.accessToken,
    organisation.id,
    userId
  );
  const member = load.ok ? load.record : undefined;
  // Grades feed the move form only; a failed read leaves that form out.
  const [grades, departments] = member
    ? await Promise.all([
        loadOrganisationGrades(session.accessToken, organisation.id),
        // Names for the grade list; a failed read leaves the grade labels alone.
        loadSetupDepartments(session.accessToken, organisation.id),
      ])
    : [undefined, undefined];

  return (
    <OrganisationPage>
      <AllOrganisationsLink count={organisations.length} />
      <header className="space-y-1">
        <p className="text-muted-foreground text-sm font-medium">
          <Link
            className="inline-flex min-h-11 items-center underline-offset-4 hover:underline"
            href={`/${organisation.slug}/staff` as Route}
          >
            {organisation.name} staff
          </Link>
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">
          {member ? member.name : "Staff record"}
        </h1>
      </header>
      <StaffRecordState
        departments={departments?.ok ? departments.departments : []}
        grades={grades?.ok ? grades.grades : []}
        load={load}
        member={member}
        orgSlug={organisation.slug}
      />
    </OrganisationPage>
  );
}

function StaffRecordState({
  departments,
  grades,
  load,
  member,
  orgSlug,
}: {
  departments: DepartmentSetup[];
  grades: GradeSetup[];
  load: StaffRecordLoad;
  member: StaffRecord | undefined;
  orgSlug: string;
}) {
  if (!load.ok && load.reason === "not-admin") {
    return (
      <p className="text-muted-foreground">
        Staff records are for HR administrators of this organisation. If you
        need to see one, ask your organisation&apos;s HR administrator.
      </p>
    );
  }

  if (!load.ok && load.reason === "unavailable") {
    return (
      <p className="text-muted-foreground" role="alert">
        We could not load this staff record just now. Refresh the page to try
        again.
      </p>
    );
  }

  if (!member) {
    return (
      <section aria-labelledby="missing-heading" className="space-y-2">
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

  return (
    <>
      <section aria-labelledby="access-heading" className="space-y-3">
        <h2 className="text-lg font-semibold" id="access-heading">
          Account and access
        </h2>
        <StaffStatusBadge status={member.status} />
        <p className="text-muted-foreground text-sm break-all">
          {member.email}
        </p>
        <dl className="flex flex-col gap-2 rounded-lg border p-4">
          <StaffFact
            label="Account"
            value={member.account_active ? "enabled" : "disabled"}
          />
          <StaffFact
            label="Email"
            value={member.email_verified ? "verified" : "verification pending"}
          />
          <StaffFact
            label="Staff access"
            value={member.registration_pending ? "approval needed" : "approved"}
          />
          <StaffFact
            label="HR details"
            value={member.employment_ready ? "ready" : "incomplete"}
          />
        </dl>
      </section>
      <section aria-labelledby="employment-heading" className="space-y-3">
        <h2 className="text-lg font-semibold" id="employment-heading">
          Employment and service
        </h2>
        <dl className="flex flex-col gap-2 rounded-lg border p-4">
          <StaffFact label="Staff number" value={member.number || NOT_SET} />
          <StaffFact
            label="Employee number"
            value={member.employee_number ?? NOT_SET}
          />
          <StaffFact
            label="Department"
            value={member.department_name ?? NOT_SET}
          />
          <StaffFact label="Grade" value={member.grade_label ?? NOT_SET} />
          <StaffFact
            label="Employment type"
            value={employmentTypeLabel(member.employment_type)}
          />
          <StaffFact
            label="Employment status"
            value={employmentStatusLabel(member.employment_status)}
          />
          <StaffFact label="Start date" value={dateValue(member.start_date)} />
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
          <StaffFact label="Supervisor" value={supervisorValue(member)} />
          <StaffFact
            label="Service details source"
            value={member.service_details_source ?? NOT_SET}
          />
        </dl>
      </section>
      <StaffEdit
        departments={departments}
        grades={grades}
        member={member}
        orgSlug={orgSlug}
      />
    </>
  );
}

function dateValue(value: string | null | undefined): string {
  return value ? formatRecordDate(value) : NOT_SET;
}

const EMPLOYMENT_STATUS: Record<string, string> = {
  ACTIVE: "Active",
  INACTIVE: "Inactive",
  TERMINATED: "Ended",
};

function employmentStatusLabel(status: string | null | undefined): string {
  if (!status) {
    return NOT_SET;
  }
  return EMPLOYMENT_STATUS[status] ?? "Not recognised";
}

/** The supervisor's name from the API, or a calm note when one is set but not on this staff list. */
function supervisorValue(member: StaffRecord): string {
  if (!member.supervisor_id) {
    return NOT_SET;
  }
  return member.supervisor_name ?? "set (not on this staff list)";
}
