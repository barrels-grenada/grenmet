import type { Metadata } from "next";
import { ExportSettingsForm } from "@/components/export-settings-form";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import {
  PayrollNav,
  PayrollReadProblem,
  PayrollSection,
} from "@/components/payroll-config";
import { loadMyPermissionKeys, mayDoForOthers } from "@/lib/hr-access";
import { loadExportSettings } from "@/lib/hr-payroll-config";
import { BANK_COLUMN, GL_ACCOUNT } from "@/lib/pay-export-words";

export const metadata: Metadata = {
  title: "Export settings",
};

export const dynamic = "force-dynamic";

interface ExportProps {
  params: Promise<{ orgSlug: string }>;
}

/**
 * Bank file columns and GL account codes at `/<orgSlug>/payroll/export-settings`.
 * FastAPI decides who may read them (`hr.payroll.export`) and who may change them
 * (`hr.payroll.rates.manage`).
 */
export default async function ExportSettingsPage({ params }: ExportProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "payroll/export-settings");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const [load, access] = await Promise.all([
    loadExportSettings(accessToken, organisation.id),
    loadMyPermissionKeys(accessToken),
  ]);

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
          {mayDoForOthers(access, "hr.payroll.rates.manage") ? (
            <PayrollSection id="change-heading" title="Change them">
              <ExportSettingsForm
                accounts={load.data.gl_accounts}
                available={load.data.available_bank_columns}
                columns={load.data.bank_columns}
                orgSlug={organisation.slug}
              />
            </PayrollSection>
          ) : null}
        </>
      ) : (
        <PayrollReadProblem reason={load.reason} what="Export settings" />
      )}
    </OrganisationPage>
  );
}
