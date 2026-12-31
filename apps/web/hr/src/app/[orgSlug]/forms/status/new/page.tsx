import type { Metadata } from "next";
import type { StatusQuery } from "@/components/daily-status-body";
import { dailyStatusBody } from "@/components/daily-status-body";
import { filingDepartment } from "@/components/form-gate";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink } from "@/components/setup-screen";
import { FILED_KINDS } from "@/lib/filed-form-shared";
import { loadMyEmployment } from "@/lib/hr-me-employment";

export const metadata: Metadata = { title: "Daily status report" };

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<StatusQuery>;
}

/**
 * A new daily status report at `/<orgSlug>/forms/status/new`, for the person's own department.
 */
export default async function NewStatusPage({ params, searchParams }: Props) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "forms/status/new");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, account, organisation, organisations } = gate;
  const department = filingDepartment(
    await loadMyEmployment(accessToken, organisation.id),
    FILED_KINDS.status.a
  );
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Daily status report"
      >
        <BackLink href={`/${organisation.slug}/forms/status`}>
          Back to daily status reports
        </BackLink>
      </MyScreenHeader>
      {"problem" in department
        ? department.problem
        : await dailyStatusBody({
            accessToken,
            account,
            department,
            orgSlug: organisation.slug,
            query: await searchParams,
          })}
    </OrganisationPage>
  );
}
