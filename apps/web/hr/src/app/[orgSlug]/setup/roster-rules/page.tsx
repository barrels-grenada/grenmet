import type { Metadata, Route } from "next";
import Link from "next/link";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { RuleSetForm } from "@/components/rule-set-form";
import { BackLink, SetupLoadProblem } from "@/components/setup-screen";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { loadOrganisationRuleSet } from "@/lib/hr-setup-roster-rules";

export const metadata: Metadata = { title: "Roster rules" };

export const dynamic = "force-dynamic";

interface RosterRulesProps {
  params: Promise<{ orgSlug: string }>;
}

/**
 * Roster rules at `/<orgSlug>/setup/roster-rules`: the organisation default
 * and a link to each department's own rules. The API decides who may read and
 * change them (`roster.rules.manage`).
 */
export default async function SetupRosterRulesPage({
  params,
}: RosterRulesProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "setup/roster-rules");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const [rules, departments] = await Promise.all([
    loadOrganisationRuleSet(accessToken, organisation.id),
    loadSetupDepartments(accessToken, organisation.id),
  ]);

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Roster rules"
      >
        <BackLink href={`/${organisation.slug}/setup`}>
          Back to HR setup
        </BackLink>
      </MyScreenHeader>
      {rules.ok ? (
        <>
          <h2 className="text-lg font-semibold">Organisation default</h2>
          <p className="text-muted-foreground text-sm">
            Every department uses these unless it has its own rules.
          </p>
          <RuleSetForm
            orgSlug={organisation.slug}
            rules={rules.rules}
            saveLabel="Save organisation rules"
          />
          <h2 className="text-lg font-semibold">Departments</h2>
          {departments.ok ? (
            <ul>
              {departments.departments.map((department) => (
                <li key={department.id}>
                  <Link
                    className="inline-flex min-h-11 items-center underline underline-offset-4"
                    href={
                      `/${organisation.slug}/setup/roster-rules/${encodeURIComponent(department.id)}` as Route
                    }
                  >
                    {department.name}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <SetupLoadProblem noun="Departments" reason={departments.reason} />
          )}
        </>
      ) : (
        <SetupLoadProblem noun="Roster rules" reason={rules.reason} />
      )}
    </OrganisationPage>
  );
}
