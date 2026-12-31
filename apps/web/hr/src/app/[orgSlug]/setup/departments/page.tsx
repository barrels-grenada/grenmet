import type { Metadata, Route } from "next";
import Link from "next/link";
import { AddDepartment } from "@/components/add-department";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import {
  NotGrantedOrganisation,
  OrganisationPage,
} from "@/components/organisation-page";
import { loadSetupDepartments } from "@/lib/hr-setup";

export const metadata: Metadata = {
  title: "Departments",
};

export const dynamic = "force-dynamic";

interface SetupDepartmentsProps {
  params: Promise<{ orgSlug: string }>;
}

/**
 * Departments at `/<orgSlug>/setup/departments`: the list and a one-field
 * form to add one. Each opens to its own page, where it can be renamed.
 */
export default async function SetupDepartmentsPage({
  params,
}: SetupDepartmentsProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "setup/departments");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadSetupDepartments(accessToken, organisation.id);

  if (!load.ok && load.reason === "not-found") {
    return (
      <OrganisationPage account={gate.account}>
        <NotGrantedOrganisation count={organisations.length} />
      </OrganisationPage>
    );
  }

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Departments"
      >
        <Link
          className="inline-flex min-h-11 items-center text-sm underline underline-offset-4"
          href={`/${organisation.slug}/setup` as Route}
        >
          Back to HR setup
        </Link>
      </MyScreenHeader>
      <DepartmentsBody load={load} orgSlug={organisation.slug} />
    </OrganisationPage>
  );
}

function DepartmentsBody({
  load,
  orgSlug,
}: {
  load: Awaited<ReturnType<typeof loadSetupDepartments>>;
  orgSlug: string;
}) {
  if (!load.ok) {
    if (load.reason === "not-admin") {
      return (
        <p className="text-muted-foreground">
          Departments are set up by HR administrators of this organisation.
        </p>
      );
    }
    return (
      <p className="text-muted-foreground" role="alert">
        We could not load the departments just now. Refresh the page to try
        again.
      </p>
    );
  }
  return (
    <>
      <AddDepartment orgSlug={orgSlug} />
      {load.departments.length === 0 ? (
        <p className="text-muted-foreground">
          No departments yet. Add the first one above.
        </p>
      ) : (
        <ul>
          {load.departments.map((department) => (
            <li key={department.id}>
              <Link
                className="inline-flex min-h-11 items-center underline underline-offset-4"
                href={
                  `/${orgSlug}/setup/departments/${encodeURIComponent(department.id)}` as Route
                }
              >
                {department.name}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
