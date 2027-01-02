import type { Metadata, Route } from "next";
import Link from "next/link";
import { AddStaff } from "@/components/add-staff";
import { NoAccess } from "@/components/no-access";
import {
  AllOrganisationsLink,
  NotGrantedOrganisation,
  OrganisationPage,
  WideOrganisationPage,
} from "@/components/organisation-page";
import { StaffList } from "@/components/staff-list";
import { StaffRecordBody } from "@/components/staff-record";
import { jobRolesOffered } from "@/lib/hr-job-roles";
import { employmentEdits, offersRoleAccess } from "@/lib/hr-role-access";
import { loadSetupDepartments } from "@/lib/hr-setup";
import {
  loadOrganisationGrades,
  loadOrganisationStaff,
  loadStaffRecord,
} from "@/lib/hr-staff";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { todayInGrenada } from "@/lib/roster-format";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = {
  title: "Staff",
};

export const dynamic = "force-dynamic";

interface OrganisationStaffProps {
  params: Promise<{ orgSlug: string }>;
  searchParams?: Promise<{ record?: string | string[] }>;
}

/**
 * The staff list for one organisation, at `/<orgSlug>/staff`. The slug must be
 * in the person's own list first; the API then decides whether they may see
 * the staff of that organisation (HR administrators only).
 */
export default async function OrganisationStaffPage({
  params,
  searchParams,
}: OrganisationStaffProps) {
  const { orgSlug } = await params;
  const session = await requireSession(`/${orgSlug}/staff`);
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);

  if (access.state === "unavailable") {
    return (
      <OrganisationPage account={session.userId}>
        <p className="text-muted-foreground" role="alert">
          We could not load this organisation just now. Refresh the page to try
          again.
        </p>
      </OrganisationPage>
    );
  }

  if (access.state === "no-access") {
    return (
      <OrganisationPage account={session.userId}>
        <NoAccess account={session.userId} />
      </OrganisationPage>
    );
  }

  if (access.state === "not-granted") {
    return (
      <OrganisationPage account={session.userId}>
        <NotGrantedOrganisation count={access.organisations.length} />
      </OrganisationPage>
    );
  }

  const { organisation, organisations } = access;
  const load = await loadOrganisationStaff(
    session.accessToken,
    organisation.id
  );

  if (!load.ok && load.reason === "not-found") {
    return (
      <OrganisationPage account={session.userId}>
        <NotGrantedOrganisation count={organisations.length} />
      </OrganisationPage>
    );
  }

  if (!load.ok) {
    return (
      <OrganisationPage account={session.userId}>
        <AllOrganisationsLink count={organisations.length} />
        <header>
          <Link
            className="text-muted-foreground inline-flex min-h-11 items-center text-sm underline-offset-4 hover:underline"
            href={`/${organisation.slug}` as Route}
          >
            {organisation.name}
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight">Staff</h1>
        </header>
        {load.reason === "not-admin" ? (
          <p className="text-muted-foreground">
            The staff list is for HR administrators of this organisation. If you
            need to see it, ask your organisation&apos;s HR administrator.
          </p>
        ) : (
          <p className="text-muted-foreground" role="alert">
            We could not load the staff list just now. Refresh the page to try
            again.
          </p>
        )}
      </OrganisationPage>
    );
  }

  const requested = (await searchParams)?.record;
  // Reading a record is logged, so only the one named in the address is read.
  const selected = load.staff.find(({ user_id }) => user_id === requested);
  const [gradeLoad, departmentLoad, recordLoad, jobRoles, mine] =
    await Promise.all([
      loadOrganisationGrades(session.accessToken, organisation.id),
      loadSetupDepartments(session.accessToken, organisation.id),
      selected
        ? loadStaffRecord(
            session.accessToken,
            organisation.id,
            selected.user_id
          )
        : null,
      jobRolesOffered(session.accessToken),
      selected ? offersRoleAccess(session.accessToken, organisation.id) : false,
    ]);
  const departments = departmentLoad.ok ? departmentLoad.departments : [];
  const grades = gradeLoad.ok ? gradeLoad.grades : [];
  const selectedMember = recordLoad?.ok ? recordLoad.record : undefined;
  const today = todayInGrenada();

  return (
    <WideOrganisationPage account={session.userId}>
      <StaffList
        account={session.userId}
        addStaff={
          gradeLoad.ok ? (
            <AddStaff
              grades={grades}
              jobRoles={jobRoles}
              orgSlug={organisation.slug}
            />
          ) : null
        }
        departments={departments}
        grades={grades}
        orgSlug={organisation.slug}
        record={
          recordLoad ? (
            <StaffRecordBody
              departments={departments}
              edits={
                selectedMember
                  ? await employmentEdits(
                      session.accessToken,
                      organisation.id,
                      selectedMember,
                      session.userId
                    )
                  : undefined
              }
              grades={grades}
              jobRoles={jobRoles}
              load={recordLoad}
              orgSlug={organisation.slug}
              roleAccess={mine === true}
              today={today}
            />
          ) : null
        }
        selectedId={selected?.user_id}
        staff={load.staff.map((member) => ({
          account_active: member.account_active,
          department_id: member.department_id,
          email: member.email,
          email_verified: member.email_verified,
          employee_number: member.employee_number,
          employment_ready: member.employment_ready,
          employment_status: member.employment_status,
          employment_type: member.employment_type,
          grade_id: member.grade_id,
          name: member.name,
          number: member.number,
          probation_completed_date: member.probation_completed_date,
          probation_end_date: member.probation_end_date,
          registration_pending: member.registration_pending,
          start_date: member.start_date,
          status: member.status,
          user_id: member.user_id,
        }))}
        today={today}
      />
    </WideOrganisationPage>
  );
}
