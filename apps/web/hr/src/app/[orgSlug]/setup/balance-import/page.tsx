import type { Metadata } from "next";
import { BalanceImportForm } from "@/components/balance-import-form";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink } from "@/components/setup-screen";

export const metadata: Metadata = { title: "Import leave balances" };

export const dynamic = "force-dynamic";

interface BalanceImportProps {
  params: Promise<{ orgSlug: string }>;
}

/**
 * Opening leave balance import at `/<orgSlug>/setup/balance-import` (#3905).
 * The API decides who may use it (`hr.setup.manage`) and checks every row.
 */
export default async function SetupBalanceImportPage({
  params,
}: BalanceImportProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "setup/balance-import");
  if (!gate.ready) {
    return gate.page;
  }
  const { organisation, organisations } = gate;
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Import leave balances"
      >
        <BackLink href={`/${organisation.slug}/setup`}>
          Back to HR setup
        </BackLink>
      </MyScreenHeader>
      <p className="text-muted-foreground max-w-prose text-sm">
        Upload a CSV from the official leave records with the columns{" "}
        <code>employee_number</code>, <code>leave_type</code> and{" "}
        <code>balance</code>. Other columns are ignored. Leave types must be
        exact codes such as VACATION or SICK. Check the file first; balances are
        posted only when every row is valid.
      </p>
      <BalanceImportForm orgSlug={organisation.slug} />
    </OrganisationPage>
  );
}
