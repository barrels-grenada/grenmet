import type { PayItemMethod } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import {
  PayrollList,
  PayrollNav,
  PayrollReadProblem,
  PayrollSection,
  ROW_CLASS,
  RuleStateBadge,
} from "@/components/payroll-config";
import { loadPayItems } from "@/lib/hr-payroll-setup";
import { datesWords } from "@/lib/pay-table-words";

export const metadata: Metadata = {
  title: "Pay items",
};

export const dynamic = "force-dynamic";

const METHOD: Record<PayItemMethod, string> = {
  ATTENDANCE_BASE: "from approved attendance",
  BASIC_SALARY: "one a person in each period",
  MANUAL: "entered by hand",
  OVERTIME_BAND: "from the overtime rules",
  PUBLIC_HOLIDAY: "from work on public holidays",
  THRESHOLD_EVENT: "when a shift runs past a limit",
  TIME_WINDOW: "from hours between set times",
};

/**
 * Pay items at `/<orgSlug>/payroll/items`: what payroll counts, without any amount. They
 * come with the system, so there is nothing to change here.
 */
export default async function PayItemsPage({
  params,
}: {
  params: Promise<{ orgSlug: string }>;
}) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "payroll/items");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const items = await loadPayItems(accessToken, organisation.id);
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Pay items"
      >
        <PayrollNav orgSlug={organisation.slug} />
      </MyScreenHeader>
      <PayrollSection id="items-heading" title="What payroll counts">
        {items.ok ? (
          <PayrollList label="Pay items">
            {items.data.data.map((item) => (
              <li className={ROW_CLASS} key={item.id}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{item.name}</span>
                  <RuleStateBadge state={item.rule_state} />
                </div>
                <p>
                  {item.unit === "HOURS" ? "Hours" : "Count"},{" "}
                  {METHOD[item.method] ?? item.method}
                  {item.is_active ? "" : ", no longer used"}
                </p>
                <p className="text-muted-foreground">
                  {item.code} ·{" "}
                  {datesWords(item.effective_from, item.effective_to)}
                  {item.source_reference ? ` · ${item.source_reference}` : ""}
                </p>
              </li>
            ))}
          </PayrollList>
        ) : (
          <PayrollReadProblem reason={items.reason} what="Pay items" />
        )}
        {items.ok && items.data.data.length === 0 ? (
          <p className="text-muted-foreground">No pay items yet.</p>
        ) : null}
      </PayrollSection>
    </OrganisationPage>
  );
}
