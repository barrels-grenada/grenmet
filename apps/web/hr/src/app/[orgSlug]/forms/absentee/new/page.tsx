import type { Metadata } from "next";
import { absenteeBody } from "@/components/absentee-body";
import { filingDepartment } from "@/components/form-gate";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink } from "@/components/setup-screen";
import { FILED_KINDS } from "@/lib/filed-form-shared";
import { loadMyEmployment } from "@/lib/hr-me-employment";

export const metadata: Metadata = { title: "Absentee report" };

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ orgSlug: string }>;
}

/**
 * A new absentee report at `/<orgSlug>/forms/absentee/new`, for the person's own department.
 */
export default async function NewAbsenteePage({ params }: Props) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "forms/absentee/new");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, account, organisation, organisations } = gate;
  const department = filingDepartment(
    await loadMyEmployment(accessToken, organisation.id),
    FILED_KINDS.absentee.a
  );
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Absentee report"
      >
        <BackLink href={`/${organisation.slug}/forms/absentee`}>
          Back to my absentee reports
        </BackLink>
      </MyScreenHeader>
      {"problem" in department
        ? department.problem
        : await absenteeBody({
            accessToken,
            account,
            department,
            organisation,
          })}
    </OrganisationPage>
  );
}
