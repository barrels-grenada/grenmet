import type { Metadata, Route } from "next";
import Link from "next/link";
import { GradeForm } from "@/components/grade-form";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink, SetupLoadProblem } from "@/components/setup-screen";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { loadOrganisationGrades } from "@/lib/hr-staff";

export const metadata: Metadata = { title: "Grades" };

export const dynamic = "force-dynamic";

interface GradesProps {
  params: Promise<{ orgSlug: string }>;
}

/**
 * Grades at `/<orgSlug>/setup/grades`: every grade of the organisation by
 * department, and a form to add one. The API decides who may see it.
 */
export default async function SetupGradesPage({ params }: GradesProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "setup/grades");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const [departments, grades] = await Promise.all([
    loadSetupDepartments(accessToken, organisation.id),
    loadOrganisationGrades(accessToken, organisation.id),
  ]);

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Grades"
      >
        <BackLink href={`/${organisation.slug}/setup`}>
          Back to HR setup
        </BackLink>
      </MyScreenHeader>
      {grades.ok && departments.ok ? (
        <>
          {departments.departments.length === 0 ? (
            <p className="text-muted-foreground">
              Add a department first: grades belong to a department.
            </p>
          ) : (
            <GradeForm
              departments={departments.departments}
              orgSlug={organisation.slug}
            />
          )}
          {grades.grades.length === 0 ? (
            <p className="text-muted-foreground">No grades yet.</p>
          ) : (
            <ul className="space-y-4">
              {departments.departments.map((department) => {
                const own = grades.grades
                  .filter((grade) => grade.department_id === department.id)
                  .sort((a, b) => a.rank - b.rank);
                if (own.length === 0) {
                  return null;
                }
                return (
                  <li className="space-y-1" key={department.id}>
                    <h2 className="font-semibold">{department.name}</h2>
                    <ul>
                      {own.map((grade) => (
                        <li key={grade.id}>
                          <Link
                            className="inline-flex min-h-11 items-center underline underline-offset-4"
                            href={
                              `/${organisation.slug}/setup/grades/${encodeURIComponent(grade.id)}` as Route
                            }
                          >
                            {grade.label} ({grade.code}, rank {grade.rank})
                            {grade.is_active ? "" : " - retired"}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      ) : (
        <SetupLoadProblem
          noun="Grades"
          reason={problemReason(grades, departments)}
        />
      )}
    </OrganisationPage>
  );
}

function problemReason(
  grades: Awaited<ReturnType<typeof loadOrganisationGrades>>,
  departments: Awaited<ReturnType<typeof loadSetupDepartments>>
): "not-admin" | "not-found" | "unavailable" {
  if (!grades.ok) {
    return grades.reason;
  }
  return departments.ok ? "unavailable" : departments.reason;
}
