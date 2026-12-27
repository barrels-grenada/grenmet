import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import {
  PayrollNav,
  PayrollReadProblem,
  PayrollSection,
  PortalNote,
} from "@/components/payroll-config";
import { env } from "@/env";
import { portalHref } from "@/lib/advanced-links";
import { loadExportSettings } from "@/lib/hr-payroll-config";

export const metadata: Metadata = {
  title: "Export settings",
};

export const dynamic = "force-dynamic";

interface ExportProps {
  params: Promise<{ orgSlug: string }>;
}

/** Plain names for the keys the API sends. An unknown key shows as itself. */
const BANK_COLUMN: Record<string, string> = {
  employee_number: "Employee number",
  payroll_reference: "Payroll reference",
  employee_name: "Employee name",
  bank_account: "Bank account",
  net_amount: "Net amount",
  net_minor: "Net amount in cents",
  currency: "Currency",
  reference: "Payment reference",
};

const GL_ACCOUNT: Record<string, string> = {
  GROSS_PAY_EXPENSE: "Gross pay expense",
  EMPLOYER_CONTRIBUTION_EXPENSE: "Employer contributions expense",
  NET_PAY_PAYABLE: "Net pay payable",
  INCOME_TAX_PAYABLE: "Income tax payable",
  SOCIAL_INSURANCE_PAYABLE: "Social insurance payable",
  OTHER_DEDUCTIONS_PAYABLE: "Other deductions payable",
};

/**
 * Bank file columns and GL account codes at `/<orgSlug>/payroll/export-settings`,
 * read only. FastAPI decides who may read them (`hr.payroll.export`). Changing
 * them stays in the staff portal.
 */
export default async function ExportSettingsPage({ params }: ExportProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "payroll/export-settings");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadExportSettings(accessToken, organisation.id);

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Export settings"
      >
        <PayrollNav orgSlug={organisation.slug} />
      </MyScreenHeader>
      {load.ok ? (
        <>
          <PayrollSection id="bank-heading" title="Bank file columns">
            <ol
              aria-label="Bank file columns"
              className="list-inside list-decimal text-sm"
            >
              {load.data.bank_columns.map((key) => (
                <li key={key}>{BANK_COLUMN[key] ?? key}</li>
              ))}
            </ol>
            <p className="text-muted-foreground text-sm">
              Bank account numbers are not stored in this system, so that column
              reads NOT STORED.
            </p>
          </PayrollSection>
          <PayrollSection id="gl-heading" title="GL account codes">
            <dl className="grid gap-2 text-sm sm:grid-cols-2">
              {Object.entries(GL_ACCOUNT).map(([key, label]) => (
                <div key={key}>
                  <dt>{label}</dt>
                  <dd className="text-muted-foreground font-mono">
                    {load.data.gl_accounts[key] || "Not set"}
                  </dd>
                </div>
              ))}
            </dl>
          </PayrollSection>
        </>
      ) : (
        <PayrollReadProblem reason={load.reason} what="Export settings" />
      )}
      <PortalNote
        href={portalHref(env.GAA_ADMIN_APP_URL, "/hr/payroll/export-settings")}
      />
    </OrganisationPage>
  );
}
