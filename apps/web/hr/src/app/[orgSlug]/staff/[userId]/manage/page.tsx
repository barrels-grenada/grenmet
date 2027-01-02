import type { StaffRecord } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink } from "@/components/setup-screen";
import {
  ApproveForm,
  ChoicesProblem,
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
        await manageStaff({ accessToken, member, organisation })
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
async function manageStaff({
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
  // Hired again after the access ended: that employment can still be ended here.
  const employed =
    member.employment_status === "ACTIVE" ||
    member.employment_status === "INACTIVE";
  let approve = <ChoicesProblem what="the departments and grades" />;
  if (!member.registration_pending || (grades.ok && departments.ok)) {
    // Also when nobody waits any more: it then keeps the answer to the approval.
    approve = (
      <ApproveForm
        grades={gradeOptions(
          grades.ok ? grades.grades : [],
          departments.ok ? departments.departments : []
        )}
        member={member}
        orgSlug={organisation.slug}
      />
    );
  }
  const supervisor = staff.ok ? (
    <SupervisorForm
      choices={supervisorChoices(member, staff.staff)}
      member={member}
      orgSlug={organisation.slug}
    />
  ) : (
    <ChoicesProblem what="the staff list" />
  );
  return (
    <>
      {ended ? null : approve}
      {ended || member.registration_pending ? null : supervisor}
      {member.number ? (
        <EndAccessForm
          ended={ended && !employed}
          name={member.name}
          orgSlug={organisation.slug}
          userId={member.user_id}
        />
      ) : (
        <p className="text-muted-foreground">
          {member.name} has no staff access yet.
        </p>
      )}
    </>
  );
}
