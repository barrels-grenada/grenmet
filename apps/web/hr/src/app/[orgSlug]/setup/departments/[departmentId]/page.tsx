import type { Metadata } from "next";
import {
  RenameDepartmentForm,
  StandardSetupForm,
} from "@/components/department-forms";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink, SetupLoadProblem } from "@/components/setup-screen";
import { loadSetupDepartments } from "@/lib/hr-setup";
import {
  countMissing,
  hasStandardSetup,
  loadStandardSetup,
} from "@/lib/hr-setup-department";
import { decodeParam } from "@/lib/route-param";

export const metadata: Metadata = { title: "Department" };

export const dynamic = "force-dynamic";

interface DepartmentProps {
  params: Promise<{ departmentId: string; orgSlug: string }>;
}

/** One department at `/<orgSlug>/setup/departments/<id>`: its name, and what its setup lacks. */
export default async function SetupDepartmentPage({ params }: DepartmentProps) {
  const { departmentId: raw, orgSlug } = await params;
  const departmentId = decodeParam(raw);
  const gate = await openMyScreen(orgSlug, "setup/departments");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadSetupDepartments(accessToken, organisation.id);
  const department = load.ok
    ? load.departments.find((item) => item.id === departmentId)
    : undefined;
  const standard =
    department && hasStandardSetup(department.id)
      ? await loadStandardSetup(accessToken, department.id)
      : undefined;
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title={department?.name ?? "Department"}
      >
        <BackLink href={`/${organisation.slug}/setup/departments`}>
          Back to departments
        </BackLink>
      </MyScreenHeader>
      {load.ok ? null : (
        <SetupLoadProblem noun="Departments" reason={load.reason} />
      )}
      {load.ok && !department ? (
        <p className="text-muted-foreground">
          This department could not be found.
        </p>
      ) : null}
      {department ? (
        <RenameDepartmentForm
          department={department}
          orgSlug={organisation.slug}
        />
      ) : null}
      {standard && !standard.ok && standard.reason === "unavailable" ? (
        <p className="text-muted-foreground" role="alert">
          We could not check the ready-made setup just now. Refresh the page to
          try again.
        </p>
      ) : null}
      {standard?.ok ? (
        <StandardSetupForm
          missing={countMissing(standard.value)}
          orgSlug={organisation.slug}
          preview={standard.value}
        />
      ) : null}
    </OrganisationPage>
  );
}
