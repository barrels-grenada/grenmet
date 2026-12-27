import type {
  EmployeeBasicPayPublic,
  PayItemPublic,
  PayItemRatePublic,
} from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { PayStepUpForm, StepUpNotice } from "@/components/pay-step-up-form";
import {
  PayrollList,
  PayrollNav,
  PayrollReadProblem,
  PayrollSection,
  PortalNote,
  ROW_CLASS,
  RuleStateBadge,
} from "@/components/payroll-config";
import { env } from "@/env";
import { portalHref } from "@/lib/advanced-links";
import { loadPayRates } from "@/lib/hr-payroll-config";
import { stepUpNotice } from "@/lib/hr-step-up";
import { formatMinorAmount, formatRecordDate } from "@/lib/my-record-format";

export const metadata: Metadata = {
  title: "Pay rates",
};

export const dynamic = "force-dynamic";

interface RatesProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function dates(from: string, to: string | null): string {
  return to
    ? `${formatRecordDate(from)} to ${formatRecordDate(to)}`
    : `From ${formatRecordDate(from)}`;
}

function rateText(rate: PayItemRatePublic): string {
  if (rate.rate_kind === "HOURLY_MULTIPLIER") {
    return `${rate.multiplier ?? "?"} times the hourly rate`;
  }
  if (rate.amount_minor === null || rate.amount_minor === undefined) {
    return "Not priced";
  }
  const base = formatMinorAmount(rate.amount_minor, rate.currency);
  return rate.guaranteed_hours
    ? `${base}, guaranteed ${rate.guaranteed_hours} hours at ${rate.guaranteed_multiplier ?? "?"} times`
    : base;
}

/**
 * Pay rates at `/<orgSlug>/payroll/rates`, read only: dated basic pay and item
 * rates. FastAPI decides who may read amounts; a refusal is explained and no
 * amount is logged. Changing a rate stays in the staff portal.
 */
export default async function PayRatesPage({
  params,
  searchParams,
}: RatesProps) {
  const { orgSlug } = await params;
  const notice = stepUpNotice((await searchParams).step_up);
  const gate = await openMyScreen(orgSlug, "payroll/rates");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const { basicPay, rates, items } = await loadPayRates(
    accessToken,
    organisation.id
  );
  const itemName = new Map<string, PayItemPublic["name"]>(
    items.ok ? items.data.data.map((item) => [item.id, item.name]) : []
  );

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Pay rates"
      >
        <PayrollNav orgSlug={organisation.slug} />
      </MyScreenHeader>
      <StepUpNotice notice={notice} />
      {[basicPay, rates].some(
        (read) => !read.ok && read.reason === "step-up"
      ) ? (
        <PayStepUpForm
          notice={notice}
          orgSlug={organisation.slug}
          section="rates"
        />
      ) : null}
      <PayrollSection id="basic-pay-heading" title="Basic pay">
        {basicPay.ok ? (
          <BasicPay rows={basicPay.data.data} />
        ) : (
          <PayrollReadProblem reason={basicPay.reason} what="Basic pay" />
        )}
      </PayrollSection>
      <PayrollSection id="item-rates-heading" title="Item rates">
        <p className="text-muted-foreground text-sm">
          Rates marked Provisional are not confirmed in writing yet. Their
          figures can be previewed but not issued.
        </p>
        {rates.ok ? (
          <Rates itemName={itemName} rows={rates.data.data} />
        ) : (
          <PayrollReadProblem reason={rates.reason} what="Item rates" />
        )}
      </PayrollSection>
      <PortalNote
        href={portalHref(env.GAA_ADMIN_APP_URL, "/hr/payroll/pay-rates")}
      />
    </OrganisationPage>
  );
}

function BasicPay({ rows }: { rows: EmployeeBasicPayPublic[] }) {
  if (rows.length === 0) {
    return <p className="text-muted-foreground">No basic pay recorded yet.</p>;
  }
  return (
    <PayrollList label="Basic pay">
      {rows.map((row) => (
        <li className={ROW_CLASS} key={row.id}>
          <p className="font-medium">{row.employee_name}</p>
          <p>
            {formatMinorAmount(row.amount_minor, row.currency)}{" "}
            {row.pay_basis === "SALARIED" ? "a month, salaried" : "an hour"}
          </p>
          <p className="text-muted-foreground">
            {row.standard_monthly_hours} standard hours a month,{" "}
            {dates(row.effective_from, row.effective_to).toLowerCase()}
          </p>
        </li>
      ))}
    </PayrollList>
  );
}

function Rates({
  itemName,
  rows,
}: {
  itemName: Map<string, string>;
  rows: PayItemRatePublic[];
}) {
  if (rows.length === 0) {
    return <p className="text-muted-foreground">No item rates recorded yet.</p>;
  }
  return (
    <PayrollList label="Item rates">
      {rows.map((rate) => (
        <li className={ROW_CLASS} key={rate.id}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">
              {itemName.get(rate.pay_item_id) ?? "Pay item"}
            </span>
            <RuleStateBadge state={rate.rule_state} />
          </div>
          <p>{rateText(rate)}</p>
          <p className="text-muted-foreground">
            {dates(rate.effective_from, rate.effective_to)}
          </p>
        </li>
      ))}
    </PayrollList>
  );
}
