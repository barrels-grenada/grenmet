import type { StaffSetup } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink } from "@/components/setup-screen";
import type { GradeOption } from "@/components/staff-manage-forms";
import {
  AddWaitingForm,
  ChoicesProblem,
} from "@/components/staff-manage-forms";
import type { HrLoad } from "@/lib/hr-load";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { loadOrganisationGrades } from "@/lib/hr-staff";
import { loadWaitingAccounts } from "@/lib/hr-staff-manage";
import { gradeOptions } from "@/lib/staff-choices";

export const metadata: Metadata = { title: "Accounts without an employer" };

export const dynamic = "force-dynamic";

interface WaitingProps {
  params: Promise<{ orgSlug: string }>;
}

/**
 * Accounts that belong to no organisation yet, at `/<orgSlug>/staff/waiting`: the person
 * asked for staff access, or somebody made the account first. Superusers only; the API decides.
 */
export default async function WaitingAccountsPage({ params }: WaitingProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "staff/waiting");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const [waiting, grades, departments] = await Promise.all([
    loadWaitingAccounts(accessToken),
    loadOrganisationGrades(accessToken, organisation.id),
    loadSetupDepartments(accessToken, organisation.id),
  ]);
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Accounts without an employer"
      >
        <BackLink href={`/${organisation.slug}/staff`}>Back to staff</BackLink>
      </MyScreenHeader>
      <Waiting
        grades={
          grades.ok && departments.ok
            ? gradeOptions(grades.grades, departments.departments)
            : null
        }
        load={waiting}
        orgSlug={organisation.slug}
      />
    </OrganisationPage>
  );
}

function Waiting({
  grades,
  load,
  orgSlug,
}: {
  /** Null when they did not load. */
  grades: readonly GradeOption[] | null;
  load: HrLoad<StaffSetup[]>;
  orgSlug: string;
}) {
  if (!load.ok) {
    return load.reason === "not-granted" ? (
      <p className="text-muted-foreground">
        These accounts are for Barrels administrators.
      </p>
    ) : (
      <p className="text-muted-foreground" role="alert">
        We could not load the accounts just now. Refresh the page to try again.
      </p>
    );
  }
  if (load.value.length === 0) {
    return <p className="text-muted-foreground">No accounts are waiting.</p>;
  }
  return (
    <>
      <p className="max-w-xl text-sm">
        These accounts belong to no organisation yet. Make sure you know who
        somebody is before you add them here. They get ordinary staff access and
        an email.
      </p>
      {grades ? null : <ChoicesProblem what="the departments and grades" />}
      <ul className="divide-border divide-y">
        {load.value.map((account) => (
          <li className="space-y-3 py-4" key={account.user_id}>
            <div className="wrap-anywhere">
              <h2 className="font-semibold">{account.name}</h2>
              <p className="text-muted-foreground text-sm">
                {account.email},{" "}
                {account.email_verified
                  ? "email confirmed"
                  : "email not confirmed"}
              </p>
            </div>
            {grades ? (
              <AddWaitingForm
                account={{
                  id: account.user_id,
                  name: account.name,
                  version: account.version ?? "",
                }}
                grades={grades}
                orgSlug={orgSlug}
              />
            ) : null}
          </li>
        ))}
      </ul>
    </>
  );
}
