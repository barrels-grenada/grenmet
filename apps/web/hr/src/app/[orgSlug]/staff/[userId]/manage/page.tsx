import type { StaffRecord } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink } from "@/components/setup-screen";
import {
  ApproveForm,
  EndAccessForm,
  SupervisorForm,
} from "@/components/staff-manage-forms";
import { StaffRecordProblem } from "@/components/staff-record";
import { loadSetupDepartments } from "@/lib/hr-setup";
import {
  loadOrganisationGrades,
  loadOrganisationStaff,
  loadStaffRecord,
} from "@/lib/hr-staff";
import { gradeOptions, supervisorChoices } from "@/lib/staff-choices";

export const metadata: Metadata = { title: "Supervisor and staff access" };

export const dynamic = "force-dynamic";

interface ManageStaffProps {
  params: Promise<{ orgSlug: string; userId: string }>;
}

/**
 * Approve one person, choose their supervisor or end their staff access, at
 * `/<orgSlug>/staff/<userId>/manage`. A page of its own, because it needs the whole
 * staff list for the supervisor and every read of that list is logged.
 */
export default async function ManageStaffPage({ params }: ManageStaffProps) {
  const { orgSlug, userId } = await params;
  const gate = await openMyScreen(
    orgSlug,
    `staff/${encodeURIComponent(userId)}/manage`
  );
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadStaffRecord(accessToken, organisation.id, userId);
  const member = load.ok ? load.record : undefined;
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title={member ? member.name : "Staff record"}
      >
        <BackLink
          href={
            member
              ? `/${organisation.slug}/staff/${member.user_id}`
              : `/${organisation.slug}/staff`
          }
        >
          {member ? "Back to the staff record" : "Back to staff"}
        </BackLink>
      </MyScreenHeader>
      {member ? (
        <ManageStaff
          accessToken={accessToken}
          member={member}
          organisation={organisation}
        />
      ) : (
        <StaffRecordProblem
          orgSlug={organisation.slug}
          reason={load.ok ? "unavailable" : load.reason}
        />
      )}
    </OrganisationPage>
  );
}

/** The forms of one person: to let them in, for their supervisor, and to end their access. */
async function ManageStaff({
  accessToken,
  member,
  organisation,
}: {
  accessToken: string;
  member: StaffRecord;
  organisation: { id: string; slug: string };
}) {
  const [grades, departments, staff] = await Promise.all([
    loadOrganisationGrades(accessToken, organisation.id),
    loadSetupDepartments(accessToken, organisation.id),
    loadOrganisationStaff(accessToken, organisation.id),
  ]);
  const ended = member.status === "inactive";
  return (
    <>
      {ended ? null : (
        <ApproveForm
          grades={gradeOptions(
            grades.ok ? grades.grades : [],
            departments.ok ? departments.departments : []
          )}
          member={member}
          orgSlug={organisation.slug}
        />
      )}
      {ended || member.registration_pending ? null : (
        <SupervisorForm
          choices={supervisorChoices(member, staff.ok ? staff.staff : [])}
          member={member}
          orgSlug={organisation.slug}
        />
      )}
      <EndAccessForm
        ended={ended}
        name={member.name}
        orgSlug={organisation.slug}
        userId={member.user_id}
      />
    </>
  );
}
