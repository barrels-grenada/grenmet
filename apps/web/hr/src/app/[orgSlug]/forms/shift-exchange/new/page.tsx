import type { Metadata } from "next";
import { exchangeBody } from "@/components/exchange-body";
import { filingDepartment } from "@/components/form-gate";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink } from "@/components/setup-screen";
import { FILED_KINDS } from "@/lib/filed-form-shared";
import { loadMyEmployment } from "@/lib/hr-me-employment";

export const metadata: Metadata = { title: "Shift exchange" };

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ orgSlug: string }>;
}

/**
 * A new shift exchange at `/<orgSlug>/forms/shift-exchange/new`, for the person's own department.
 */
export default async function NewExchangePage({ params }: Props) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "forms/shift-exchange/new");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, account, organisation, organisations } = gate;
  const department = filingDepartment(
    await loadMyEmployment(accessToken, organisation.id),
    FILED_KINDS["shift-exchange"].a
  );
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Shift exchange"
      >
        <BackLink href={`/${organisation.slug}/forms/shift-exchange`}>
          Back to my shift exchanges
        </BackLink>
      </MyScreenHeader>
      {"problem" in department
        ? department.problem
        : await exchangeBody({
            accessToken,
            account,
            department,
            orgSlug: organisation.slug,
          })}
    </OrganisationPage>
  );
}
