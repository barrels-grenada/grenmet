import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { PageLinks } from "@/components/page-links";
import {
  AddLineSection,
  PayLines,
  PeriodActions,
  PeriodLinks,
  PeriodNotices,
  PeriodSummary,
  PeriodTotals,
} from "@/components/pay-period-parts";
import {
  PayrollReadProblem,
  PayrollSection,
  PeriodUnavailable,
} from "@/components/payroll-config";
import { loadPayPeriod } from "@/lib/hr-payroll-period";
import {
  loadLineChoices,
  loadPayLines,
  PAY_LINES_PER_PAGE,
} from "@/lib/hr-payroll-work";
import type { QueryValue } from "@/lib/page-query";
import { hrefWith, pickPage } from "@/lib/page-query";

export const metadata: Metadata = {
  title: "Pay period",
};

export const dynamic = "force-dynamic";

interface PeriodProps {
  params: Promise<{ orgSlug: string; periodId: string }>;
  searchParams: Promise<{
    done?: QueryValue;
    file?: QueryValue;
    page?: QueryValue;
  }>;
}

/**
 * The hours of one pay period at `/<orgSlug>/payroll/<periodId>`: what was counted, the
 * lines, and the next step. No amounts; those are on the period's own pay page. FastAPI
 * names the steps this person may take and checks each one again.
 */
export default async function PayPeriodPage({
  params,
  searchParams,
}: PeriodProps) {
  const { orgSlug, periodId } = await params;
  const gate = await openMyScreen(orgSlug, `payroll/${periodId}`);
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const query = await searchParams;
  const page = pickPage(query.page);
  const load = await loadPayPeriod(accessToken, organisation.id, periodId);
  const header = (
    <MyScreenHeader
      count={organisations.length}
      organisationName={organisation.name}
      title="Pay period"
    >
      <PeriodLinks
        current="hours"
        orgSlug={organisation.slug}
        periodId={periodId}
      />
    </MyScreenHeader>
  );
  if (!load.ok) {
    return (
      <OrganisationPage account={gate.account}>
        {header}
        <PeriodUnavailable notGranted={load.reason === "not-granted"} />
      </OrganisationPage>
    );
  }
  const { detail } = load;
  const canAdd = detail.allowed_actions.includes("add_line");
  const [lines, choices] = await Promise.all([
    loadPayLines(accessToken, periodId, page),
    canAdd ? loadLineChoices(accessToken, organisation.id) : null,
  ]);
  const path = `/${organisation.slug}/payroll/${periodId}`;
  const period = {
    orgSlug: organisation.slug,
    periodId,
    sentAt: detail.period.submitted_at ?? "",
    workflowInstanceId: detail.period.workflow_instance_id ?? "",
  };

  return (
    <OrganisationPage account={gate.account}>
      {header}
      <PeriodNotices done={query.done} file={query.file} />
      <PeriodSummary detail={detail} />
      <PeriodTotals run="REGULAR" totals={detail.totals} />
      <PeriodTotals run="ADJUSTMENT" totals={detail.totals} />
      <PeriodActions
        detail={detail}
        fileAddress={`${path}/files`}
        period={period}
      />
      {choices ? (
        <AddLineSection
          choices={choices}
          overtimeReady={detail.overtime_bands_available}
          period={period}
        />
      ) : null}
      <PayrollSection id="lines-heading" title="Pay lines">
        {lines.ok ? (
          <>
            <PayLines
              canRemove={canAdd}
              lines={lines.data.data}
              page={page}
              period={period}
            />
            <PageLinks
              hrefFor={(target) => hrefWith(path, { page: String(target) })}
              label="Pages of pay lines"
              page={page}
              pages={Math.ceil(lines.data.count / PAY_LINES_PER_PAGE)}
            />
          </>
        ) : (
          <PayrollReadProblem reason={lines.reason} what="The pay lines" />
        )}
      </PayrollSection>
    </OrganisationPage>
  );
}
