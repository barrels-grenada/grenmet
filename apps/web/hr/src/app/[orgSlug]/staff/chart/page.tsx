import type { Metadata, Route } from "next";
import Link from "next/link";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink, SetupLoadProblem } from "@/components/setup-screen";
import { employmentNotActive } from "@/components/staff-status";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { loadOrganisationStaff } from "@/lib/hr-staff";
import { chartRows } from "@/lib/staff-chart";

export const metadata: Metadata = { title: "Organisation chart" };

export const dynamic = "force-dynamic";

/** Deeper levels stay at this indent, so that names keep room on a phone. */
const DEEPEST_INDENT = 6;

interface ChartProps {
  params: Promise<{ orgSlug: string }>;
}

/** Who reports to whom, at `/<orgSlug>/staff/chart`. Read only, for HR administrators. */
export default async function StaffChartPage({ params }: ChartProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "staff/chart");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const [staff, departments] = await Promise.all([
    loadOrganisationStaff(accessToken, organisation.id),
    loadSetupDepartments(accessToken, organisation.id),
  ]);
  const names = new Map(
    departments.ok
      ? departments.departments.map((item) => [item.id, item.name])
      : []
  );
  // Somebody whose access or employment has ended leads nobody any more.
  const rows = staff.ok
    ? chartRows(
        staff.staff.filter(
          (person) =>
            person.status !== "inactive" && !employmentNotActive(person)
        )
      )
    : [];
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Organisation chart"
      >
        <BackLink href={`/${organisation.slug}/staff`}>Back to staff</BackLink>
      </MyScreenHeader>
      {staff.ok ? null : (
        <SetupLoadProblem noun="Staff records" reason={staff.reason} />
      )}
      {staff.ok && rows.length === 0 ? (
        <p className="text-muted-foreground">No staff records yet.</p>
      ) : null}
      <ol className="space-y-1">
        {rows.map(({ depth, issue, person }) => (
          <li
            key={person.user_id}
            style={{
              paddingInlineStart: `${Math.min(depth, DEEPEST_INDENT) * 1.25}rem`,
            }}
          >
            <Link
              className="inline-flex min-h-11 items-center font-medium wrap-anywhere underline-offset-4 hover:underline"
              href={
                `/${organisation.slug}/staff/${person.user_id}/manage` as Route
              }
              prefetch={false}
            >
              {person.name}
            </Link>
            <p className="text-muted-foreground text-sm">
              {names.get(person.department_id) ?? "No department yet"}, level{" "}
              {depth + 1}
              {issue ? `. ${issue}.` : ""}
            </p>
          </li>
        ))}
      </ol>
    </OrganisationPage>
  );
}
