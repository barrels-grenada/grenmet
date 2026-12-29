import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { PolicyForm } from "@/components/policy-form";
import { BackLink, SetupLoadProblem } from "@/components/setup-screen";
import { describePolicy } from "@/lib/approval-policy-labels";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { loadApprovalPolicies } from "@/lib/hr-setup-policies";

export const metadata: Metadata = { title: "Approval policies" };

export const dynamic = "force-dynamic";

interface PoliciesProps {
  params: Promise<{ orgSlug: string }>;
}

/**
 * Approval policies at `/<orgSlug>/setup/policies`: whether people may approve
 * their own requests and whether each stage needs a different person. The API
 * decides who may read and change them (`hr.setup.manage`); making a policy
 * weaker also needs `hr.approval_policy.weaken` and a fresh step-up, both
 * checked there.
 */
export default async function SetupPoliciesPage({ params }: PoliciesProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "setup/policies");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const [policies, departments] = await Promise.all([
    loadApprovalPolicies(accessToken, organisation.id),
    loadSetupDepartments(accessToken, organisation.id),
  ]);
  const departmentList = departments.ok ? departments.departments : [];

  let body = <SetupLoadProblem noun="Approval policies" reason="unavailable" />;
  if (!policies.ok) {
    body = (
      <SetupLoadProblem noun="Approval policies" reason={policies.reason} />
    );
  } else if (policies.policies.length === 0) {
    body = <p className="text-muted-foreground">No approval policies yet.</p>;
  } else {
    body = (
      <div className="space-y-8">
        <p className="text-muted-foreground">
          These decide who may approve each kind of request, for requests made
          from now on. Making approval less strict needs an extra permission and
          a current authenticator code.
        </p>
        <ul className="space-y-8">
          {policies.policies.map((policy) => {
            const { department, kind } = describePolicy(
              policy.key,
              departmentList
            );
            return (
              <li className="space-y-3" key={policy.key}>
                <h2 className="text-lg font-medium">
                  {department}: {kind}
                </h2>
                <PolicyForm
                  label={`${department} ${kind}`}
                  orgSlug={organisation.slug}
                  policy={policy}
                />
              </li>
            );
          })}
        </ul>
      </div>
    );
  }

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Approval policies"
      >
        <BackLink href={`/${organisation.slug}/setup`}>Back to setup</BackLink>
      </MyScreenHeader>
      {body}
    </OrganisationPage>
  );
}
