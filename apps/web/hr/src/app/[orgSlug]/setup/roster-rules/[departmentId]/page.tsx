import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import {
  RuleSetForm,
  UseOrganisationRulesForm,
} from "@/components/rule-set-form";
import { BackLink, SetupLoadProblem } from "@/components/setup-screen";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { loadDepartmentRuleSet } from "@/lib/hr-setup-roster-rules";
import { decodeParam } from "@/lib/route-param";

export const metadata: Metadata = { title: "Department roster rules" };

export const dynamic = "force-dynamic";

interface DepartmentRulesProps {
  params: Promise<{ departmentId: string; orgSlug: string }>;
}

const SOURCE: Record<string, string> = {
  DEFAULT: "Built-in defaults",
  DEPARTMENT: "This department's own rules",
  ORGANISATION: "Organisation rules",
};

/**
 * One department's rules. The department must be one of this organisation's
 * own (read from the API), so a foreign id is "not in this organisation" and
 * its rules are never requested.
 */
export default async function SetupDepartmentRulesPage({
  params,
}: DepartmentRulesProps) {
  const { departmentId: rawId, orgSlug } = await params;
  const departmentId = decodeParam(rawId);
  if (departmentId === null) {
    notFound();
  }
  const gate = await openMyScreen(orgSlug, "setup/roster-rules");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const departments = await loadSetupDepartments(accessToken, organisation.id);
  const department = departments.ok
    ? departments.departments.find((item) => item.id === departmentId)
    : undefined;
  const rules = department
    ? await loadDepartmentRuleSet(accessToken, department.id)
    : undefined;

  let body = (
    <p className="text-muted-foreground">
      This department is not in this organisation.
    </p>
  );
  if (!departments.ok) {
    body = <SetupLoadProblem noun="Departments" reason={departments.reason} />;
  } else if (rules && !rules.ok) {
    body = <SetupLoadProblem noun="Roster rules" reason={rules.reason} />;
  } else if (department && rules?.ok) {
    const own = rules.rules.source === "DEPARTMENT";
    body = (
      <>
        <p>{SOURCE[rules.rules.source] ?? rules.rules.source}</p>
        <UseOrganisationRulesForm
          departmentId={department.id}
          disabled={!own}
          orgSlug={organisation.slug}
        />
        <RuleSetForm
          departmentId={department.id}
          orgSlug={organisation.slug}
          rules={rules.rules}
          saveLabel={
            own ? "Save department rules" : "Give this department its own rules"
          }
        />
      </>
    );
  }

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title={department ? `${department.name} roster rules` : "Roster rules"}
      >
        <BackLink href={`/${organisation.slug}/setup/roster-rules`}>
          Back to roster rules
        </BackLink>
        <Link
          className="inline-flex min-h-11 items-center text-sm underline underline-offset-4"
          href={
            `/${organisation.slug}/setup/roster-rules/${encodeURIComponent(departmentId)}/union` as Route
          }
        >
          Union coverage
        </Link>
      </MyScreenHeader>
      {body}
    </OrganisationPage>
  );
}
