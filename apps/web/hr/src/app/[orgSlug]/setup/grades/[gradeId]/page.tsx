import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { GradeForm } from "@/components/grade-form";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink, SetupLoadProblem } from "@/components/setup-screen";
import { loadOrganisationGrades } from "@/lib/hr-staff";
import { decodeParam } from "@/lib/route-param";

export const metadata: Metadata = { title: "Edit grade" };

export const dynamic = "force-dynamic";

interface GradeProps {
  params: Promise<{ gradeId: string; orgSlug: string }>;
}

/** One grade, read from the organisation's own list (there is no per-grade route). */
export default async function SetupGradePage({ params }: GradeProps) {
  const { gradeId: rawGradeId, orgSlug } = await params;
  const gradeId = decodeParam(rawGradeId);
  if (gradeId === null) {
    notFound();
  }
  const gate = await openMyScreen(orgSlug, "setup/grades");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const grades = await loadOrganisationGrades(accessToken, organisation.id);
  const grade = grades.ok
    ? grades.grades.find((item) => item.id === gradeId)
    : undefined;

  let body = (
    <p className="text-muted-foreground">
      This grade is not in this organisation.
    </p>
  );
  if (!grades.ok) {
    body = <SetupLoadProblem noun="Grades" reason={grades.reason} />;
  } else if (grade) {
    body = (
      <GradeForm departments={[]} grade={grade} orgSlug={organisation.slug} />
    );
  }

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Edit grade"
      >
        <BackLink href={`/${organisation.slug}/setup/grades`}>
          Back to grades
        </BackLink>
      </MyScreenHeader>
      {body}
    </OrganisationPage>
  );
}
