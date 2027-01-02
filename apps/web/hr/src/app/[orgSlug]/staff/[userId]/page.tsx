import { ChevronLeft } from "lucide-react";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { NoAccess } from "@/components/no-access";
import {
  NotGrantedOrganisation,
  OrganisationPage,
} from "@/components/organisation-page";
import { StaffRecordBody } from "@/components/staff-record";
import { jobRolesOffered } from "@/lib/hr-job-roles";
import { employmentEdits, offersRoleAccess } from "@/lib/hr-role-access";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { loadOrganisationGrades, loadStaffRecord } from "@/lib/hr-staff";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { todayInGrenada } from "@/lib/roster-format";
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

  const { organisation } = access;
  const load = await loadStaffRecord(
    session.accessToken,
    organisation.id,
    userId
  );
  const member = load.ok ? load.record : undefined;
  // Grades feed the move form only; a failed read leaves that form out.
  const [grades, departments, jobRoles, mine] = member
    ? await Promise.all([
        loadOrganisationGrades(session.accessToken, organisation.id),
        // Names for the grade list; a failed read leaves the grade labels alone.
        loadSetupDepartments(session.accessToken, organisation.id),
        jobRolesOffered(session.accessToken),
        offersRoleAccess(session.accessToken, organisation.id),
      ])
    : [];

  return (
    <OrganisationPage account={session.userId}>
      <div className="flex flex-col gap-4">
        <Link
          className="text-primary focus-visible:outline-ring inline-flex min-h-11 w-fit items-center gap-1 rounded-sm pe-3 font-semibold focus-visible:outline-2"
          href={`/${organisation.slug}/staff` as Route}
          scroll={false}
        >
          <ChevronLeft aria-hidden="true" className="size-5" />
          Staff
        </Link>
        {member ? null : (
          <h1 className="text-2xl font-semibold tracking-tight">
            Staff record
          </h1>
        )}
        <StaffRecordBody
          departments={departments?.ok ? departments.departments : []}
          edits={
            member
              ? await employmentEdits(
                  session.accessToken,
                  organisation.id,
                  member,
                  session.userId
                )
              : undefined
          }
          grades={grades?.ok ? grades.grades : []}
          jobRoles={jobRoles}
          load={load}
          orgSlug={organisation.slug}
          roleAccess={mine === true}
          standalone
          today={todayInGrenada()}
        />
      </div>
    </OrganisationPage>
  );
}
