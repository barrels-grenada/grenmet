import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink, SetupLoadProblem } from "@/components/setup-screen";
import { UnionCoverageForm } from "@/components/union-coverage-form";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { loadUnionCoverage } from "@/lib/hr-setup-union-coverage";
import { decodeParam } from "@/lib/route-param";

export const metadata: Metadata = { title: "Union coverage" };

export const dynamic = "force-dynamic";

interface CoverageProps {
  params: Promise<{ departmentId: string; orgSlug: string }>;
}

/**
 * Union coverage for one department at
 * `/<orgSlug>/setup/roster-rules/<departmentId>/union`. Union membership is
 * sensitive: the list is requested only for a department of this
 * organisation, shown only when the API allows it (`roster.rules.manage`), and
 * never logged or reported.
 */
export default async function SetupUnionCoveragePage({
  params,
}: CoverageProps) {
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
  const coverage = department
    ? await loadUnionCoverage(accessToken, department.id)
    : undefined;

  let body = (
    <p className="text-muted-foreground">
      This department is not in this organisation.
    </p>
  );
  if (!departments.ok) {
    body = <SetupLoadProblem noun="Departments" reason={departments.reason} />;
  } else if (coverage && !coverage.ok) {
    body = (
      <SetupLoadProblem
        noun="Union coverage settings"
        reason={coverage.reason}
      />
    );
  } else if (department && coverage?.ok) {
    body =
      coverage.profiles.length === 0 ? (
        <p className="text-muted-foreground">
          No staff are recorded in this department yet.
        </p>
      ) : (
        <div className="space-y-8">
          <p className="text-muted-foreground">
            Staff who are not covered by the union agreement (for example
            management) are not checked against the roster rules. A worker type
            set here replaces the department's.
          </p>
          <ul className="space-y-8">
            {coverage.profiles.map((profile) => (
              <li key={profile.user_id}>
                <UnionCoverageForm
                  departmentId={department.id}
                  orgSlug={organisation.slug}
                  profile={profile}
                />
              </li>
            ))}
          </ul>
        </div>
      );
  }

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title={
          department ? `${department.name} union coverage` : "Union coverage"
        }
      >
        <BackLink
          href={`/${organisation.slug}/setup/roster-rules/${encodeURIComponent(departmentId)}`}
        >
          Back to department rules
        </BackLink>
      </MyScreenHeader>
      {body}
    </OrganisationPage>
  );
}
