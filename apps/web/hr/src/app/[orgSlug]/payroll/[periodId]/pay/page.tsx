import type { PayPeriodDetail, PaySummaryPublic } from "@barrelsgd/api-client";
import type { Metadata, Route } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import type { PeriodRef } from "@/components/pay-period-forms";
import { PeriodChangeForm } from "@/components/pay-period-forms";
import {
  Blockers,
  PayFigures,
  PayFiles,
  PeriodLinks,
  PeriodNotices,
} from "@/components/pay-period-parts";
import { PayStepUpForm } from "@/components/pay-step-up-form";
import {
  PayrollList,
  PayrollReadProblem,
  PayrollSection,
  PeriodUnavailable,
} from "@/components/payroll-config";
import { loadMyPermissionKeys } from "@/lib/hr-access";
import { loadPayPeriod } from "@/lib/hr-payroll-period";
import { loadPaySummary, loadPeriodPayslips } from "@/lib/hr-payroll-work";
import { stepUpNotice } from "@/lib/hr-step-up";
import { formatMinorAmount } from "@/lib/my-record-format";
import type { QueryValue } from "@/lib/page-query";
import { first } from "@/lib/page-query";
import { issueBlockers } from "@/lib/pay-issue-blockers";
import { dayOf, isLockedPeriod, periodName } from "@/lib/pay-period-shared";

export const metadata: Metadata = {
  title: "Pay and payslips",
};

export const dynamic = "force-dynamic";

interface PayProps {
  params: Promise<{ orgSlug: string; periodId: string }>;
  searchParams: Promise<{
    done?: QueryValue;
    file?: QueryValue;
    step_up?: QueryValue;
  }>;
}

/**
 * The amounts of one pay period at `/<orgSlug>/payroll/<periodId>/pay`: pay per person,
 * what stops it from being issued, the approval for issue, the payslips and the files made
 * from them. The API gives amounts only to payroll staff with a fresh confirmation of the
 * sign-in; no amount is logged. Permission keys only decide what is offered here.
 */
export default async function PeriodPayPage({
  params,
  searchParams,
}: PayProps) {
  const { orgSlug, periodId } = await params;
  const gate = await openMyScreen(orgSlug, `payroll/${periodId}/pay`);
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const query = await searchParams;
  const [load, summary, access] = await Promise.all([
    loadPayPeriod(accessToken, organisation.id, periodId),
    loadPaySummary(accessToken, periodId),
    loadMyPermissionKeys(accessToken),
  ]);
  const holds = (key: string) =>
    access.ok && (access.superuser === true || access.keys.has(key));
  const notice = stepUpNotice(query.step_up);
  const asked =
    (!summary.ok && summary.reason === "step-up") ||
    first(query.file) === "confirm" ||
    notice !== null;
  const locked = load.ok && isLockedPeriod(load.detail.period.status);

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Pay and payslips"
      >
        {load.ok ? <p>{periodName(load.detail.period)}</p> : null}
        <PeriodLinks
          current="pay"
          orgSlug={organisation.slug}
          periodId={periodId}
        />
      </MyScreenHeader>
      {load.ok ? (
        <>
          <PeriodNotices done={query.done} file={query.file} />
          {asked ? (
            <PayStepUpForm
              notice={notice}
              orgSlug={organisation.slug}
              section={`${periodId}/pay`}
            />
          ) : null}
          {summary.ok ? (
            <Pay
              canApprove={holds("hr.payroll.approve")}
              detail={load.detail}
              period={{
                orgSlug: organisation.slug,
                periodId,
                sentAt: load.detail.period.submitted_at ?? "",
              }}
              summary={summary.data}
              token={accessToken}
            />
          ) : (
            <PayrollReadProblem
              reason={summary.reason}
              what="The pay of this period"
            />
          )}
          {locked && holds("hr.payroll.export") ? (
            <PayrollSection id="files-heading" title="Files">
              <p className="text-muted-foreground text-sm">
                Ready once the pay is approved for issue. Every download is
                recorded.
              </p>
              <PayFiles
                fileAddress={`/${organisation.slug}/payroll/${periodId}/files`}
                files={["bank", "journal"]}
              />
            </PayrollSection>
          ) : null}
        </>
      ) : (
        <PeriodUnavailable notGranted={load.reason === "not-granted"} />
      )}
    </OrganisationPage>
  );
}

function Pay({
  canApprove,
  detail,
  period,
  summary,
  token,
}: {
  canApprove: boolean;
  detail: PayPeriodDetail;
  period: PeriodRef;
  summary: PaySummaryPublic;
  token: string;
}) {
  const blockers = issueBlockers({ canApprove, detail, summary });
  const issued = dayOf(summary.issue_approved_at);
  const mayIssue =
    !issued && canApprove && isLockedPeriod(detail.period.status);
  return (
    <>
      <PayrollSection id="figures-heading" title="Pay per person">
        {summary.provisional_figures ? (
          <p role="alert">
            Provisional figures, not to be issued. Not confirmed yet:{" "}
            {summary.blocking_tables.join(", ")}.
          </p>
        ) : null}
        {issued ? <p>Approved for issue on {issued}.</p> : null}
        <PayFigures summary={summary} />
      </PayrollSection>
      <Blockers blockers={blockers} />
      {mayIssue ? (
        <PayrollSection id="issue-heading" title="Issue the pay">
          {blockers.length === 0 ? (
            <PeriodChangeForm
              change="issue"
              label="Approve for issue"
              period={period}
              tick="I looked at the pay of this period"
            >
              This makes a payslip for everybody above. You cannot undo it.
            </PeriodChangeForm>
          ) : (
            <p className="text-muted-foreground text-sm">
              You can approve it here once nothing stops it.
            </p>
          )}
          {detail.period.status === "CLOSED" ? null : (
            <PeriodChangeForm
              change="refresh"
              label="Update the table states"
              period={period}
              quiet
            >
              Use this after a pay table was confirmed. No amount changes.
              Whoever approved the hours cannot do this.
            </PeriodChangeForm>
          )}
        </PayrollSection>
      ) : null}
      {issued ? <Payslips period={period} token={token} /> : null}
    </>
  );
}

async function Payslips({
  period,
  token,
}: {
  period: PeriodRef;
  token: string;
}) {
  const slips = await loadPeriodPayslips(token, period.periodId);
  return (
    <PayrollSection id="payslips-heading" title="Payslips">
      {slips.ok ? (
        <PayrollList label="Payslips">
          {slips.data.data.map((slip) => (
            <li
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
              key={slip.id}
            >
              <div className="min-w-0 wrap-anywhere">
                <p className="font-medium">{slip.employee_name}</p>
                <p className="text-muted-foreground">
                  {formatMinorAmount(slip.net_minor, slip.currency)} net
                </p>
              </div>
              <a
                aria-label={`Payslip of ${slip.employee_name} (PDF)`}
                className="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline"
                href={`/${period.orgSlug}/me/payslips/${slip.id}/pdf` as Route}
              >
                Payslip (PDF)
              </a>
            </li>
          ))}
        </PayrollList>
      ) : (
        <PayrollReadProblem reason={slips.reason} what="The payslips" />
      )}
    </PayrollSection>
  );
}
