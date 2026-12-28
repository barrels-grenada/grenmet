import type { PayPeriodDetail } from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { loadPayPeriod } from "@/lib/hr-payroll-period";
import { codeLabel, formatRecordDate } from "@/lib/my-record-format";

export const metadata: Metadata = {
  title: "Pay period",
};

export const dynamic = "force-dynamic";

interface PeriodProps {
  params: Promise<{ orgSlug: string; periodId: string }>;
}

const STATUS_LABEL: Record<PayPeriodDetail["period"]["status"], string> = {
  OPEN: "Open",
  IN_REVIEW: "Awaiting approval",
  APPROVED: "Approved",
  EXPORTED: "Exported",
  CLOSED: "Closed",
};

/**
 * One pay period at `/<orgSlug>/payroll/<periodId>`, read only: status and
 * quantities per pay item. No amounts and no actions; preparing, approving and
 * exporting stay in the staff portal. FastAPI decides who may read it.
 */
export default async function PayPeriodPage({ params }: PeriodProps) {
  const { orgSlug, periodId } = await params;
  const gate = await openMyScreen(orgSlug, `payroll/${periodId}`);
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadPayPeriod(accessToken, organisation.id, periodId);

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Pay period"
      >
        <Link
          className="inline-flex min-h-11 items-center text-sm font-medium underline-offset-4 hover:underline"
          href={`/${organisation.slug}/payroll` as Route}
        >
          All pay periods
        </Link>
      </MyScreenHeader>
      {load.ok ? (
        <Detail detail={load.detail} />
      ) : (
        <Unavailable notGranted={load.reason === "not-granted"} />
      )}
    </OrganisationPage>
  );
}

function Unavailable({ notGranted }: { notGranted: boolean }) {
  if (notGranted) {
    return (
      <section aria-labelledby="no-period-heading" className="space-y-2">
        <h2 className="text-lg font-semibold" id="no-period-heading">
          No access to this pay period
        </h2>
        <p className="text-muted-foreground">
          The pay period is not here, or payroll is not open to you in this
          organisation. Ask the owner of this organisation if you need it.
        </p>
      </section>
    );
  }
  return (
    <p className="text-muted-foreground" role="alert">
      We could not load this pay period just now. Refresh the page to try again.
    </p>
  );
}

function Detail({ detail }: { detail: PayPeriodDetail }) {
  const { period } = detail;
  return (
    <>
      <section aria-labelledby="period-heading" className="space-y-2">
        <h2 className="text-lg font-semibold" id="period-heading">
          {formatRecordDate(period.start_date)} to{" "}
          {formatRecordDate(period.end_date)}
        </h2>
        <p className="text-muted-foreground text-sm">{period.calendar_name}</p>
        <Badge variant="secondary">{STATUS_LABEL[period.status]}</Badge>
        <p className="text-sm">
          {detail.employee_count}{" "}
          {detail.employee_count === 1 ? "employee" : "employees"},{" "}
          {detail.line_count} {detail.line_count === 1 ? "line" : "lines"}.
          Totals cover only the departments you may read.
        </p>
      </section>
      <section aria-labelledby="totals-heading" className="space-y-3">
        <h2 className="text-lg font-semibold" id="totals-heading">
          Quantities by pay item
        </h2>
        {detail.totals.length === 0 ? (
          <p className="text-muted-foreground">No lines in this period yet.</p>
        ) : (
          <ul
            aria-label="Pay item totals"
            className="divide-border divide-y rounded-lg border"
          >
            {detail.totals.map((total) => (
              <li
                className="flex flex-col gap-1 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
                key={`${total.run_kind}-${total.pay_item_id}`}
              >
                <div className="space-y-0.5">
                  <p className="font-medium">{total.name}</p>
                  <p className="text-muted-foreground">
                    {codeLabel(total.run_kind)}, {total.line_count}{" "}
                    {total.line_count === 1 ? "line" : "lines"}
                  </p>
                </div>
                <p>
                  {total.quantity} {codeLabel(total.unit).toLowerCase()}
                </p>
              </li>
            ))}
          </ul>
        )}
        <p className="text-muted-foreground text-sm">
          Amounts, approvals and exports are in the staff portal, which asks for
          two-step verification itself.
        </p>
      </section>
    </>
  );
}
