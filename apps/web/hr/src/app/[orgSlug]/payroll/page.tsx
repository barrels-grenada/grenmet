import type { PayPeriodPublic } from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { PayrollNav } from "@/components/payroll-config";
import { env } from "@/env";
import { portalHref } from "@/lib/advanced-links";
import { loadPayPeriods } from "@/lib/hr-payroll-periods";
import { formatRecordDate } from "@/lib/my-record-format";

export const metadata: Metadata = {
  title: "Payroll",
};

export const dynamic = "force-dynamic";

interface PayrollProps {
  params: Promise<{ orgSlug: string }>;
}

const PERIOD_STATUS: Record<
  PayPeriodPublic["status"],
  {
    label: string;
    variant: "outline" | "secondary" | "solid-warning" | "light-success";
  }
> = {
  OPEN: { label: "Open", variant: "outline" },
  IN_REVIEW: { label: "Awaiting approval", variant: "solid-warning" },
  APPROVED: { label: "Approved", variant: "light-success" },
  EXPORTED: { label: "Exported", variant: "secondary" },
  CLOSED: { label: "Closed", variant: "secondary" },
};

/**
 * Pay periods at `/<orgSlug>/payroll`, read only. FastAPI decides who may list
 * them; the page shows no amounts. Preparing, approving and exporting a period
 * stay in the staff portal, which asks for two-step verification itself.
 */
export default async function PayrollPage({ params }: PayrollProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "payroll");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadPayPeriods(accessToken, organisation.id);
  const portal = portalHref(env.GAA_ADMIN_APP_URL, "/hr/payroll");

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Payroll"
      >
        <p className="text-muted-foreground text-sm">
          Pay periods and where each one stands.
        </p>
        <PayrollNav orgSlug={organisation.slug} />
      </MyScreenHeader>
      {load.ok ? (
        <Periods
          orgSlug={organisation.slug}
          periods={load.periods}
          total={load.total}
        />
      ) : (
        <Unavailable notGranted={load.reason === "not-granted"} />
      )}
      <section aria-labelledby="payroll-work-heading" className="space-y-2">
        <h2 className="text-lg font-semibold" id="payroll-work-heading">
          Prepare, approve and export
        </h2>
        <p className="text-muted-foreground text-sm">
          Hours, changes to pay rates and tables, deductions and exports are
          still in the staff portal. They open there and check your access and
          two-step verification again.
        </p>
        {portal ? (
          <a
            className="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline"
            href={portal}
          >
            Open payroll in the staff portal
          </a>
        ) : null}
      </section>
    </OrganisationPage>
  );
}

function Unavailable({ notGranted }: { notGranted: boolean }) {
  if (notGranted) {
    return (
      <section aria-labelledby="no-payroll-heading" className="space-y-2">
        <h2 className="text-lg font-semibold" id="no-payroll-heading">
          No payroll access in this organisation
        </h2>
        <p className="text-muted-foreground">
          Payroll is open only to people given a payroll permission. Ask the
          owner of this organisation if you need it.
        </p>
      </section>
    );
  }
  return (
    <p className="text-muted-foreground" role="alert">
      We could not load the pay periods just now. Refresh the page to try again.
    </p>
  );
}

function Periods({
  orgSlug,
  periods,
  total,
}: {
  orgSlug: string;
  periods: PayPeriodPublic[];
  total: number;
}) {
  return (
    <section aria-labelledby="periods-heading" className="space-y-3">
      <h2 className="text-lg font-semibold" id="periods-heading">
        Pay periods
      </h2>
      {periods.length === 0 ? (
        <p className="text-muted-foreground">No pay periods yet.</p>
      ) : (
        <ul
          aria-label="Pay periods"
          className="divide-border divide-y rounded-lg border"
        >
          {periods.map((period) => {
            const status = PERIOD_STATUS[period.status];
            return (
              <li
                className="flex flex-col gap-1 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
                key={period.id}
              >
                <div className="space-y-0.5">
                  <p className="font-medium">
                    {formatRecordDate(period.start_date)} to{" "}
                    {formatRecordDate(period.end_date)}
                  </p>
                  <p className="text-muted-foreground">
                    {period.calendar_name}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <Badge variant={status.variant}>{status.label}</Badge>
                  <Link
                    aria-label={`Open pay period ${formatRecordDate(period.start_date)} to ${formatRecordDate(period.end_date)}`}
                    className="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline"
                    href={`/${orgSlug}/payroll/${period.id}` as Route}
                  >
                    Open
                  </Link>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {total > periods.length ? (
        <p className="text-muted-foreground text-sm" role="status">
          Showing the newest {periods.length} of {total} pay periods. Older
          periods are in the staff portal.
        </p>
      ) : null}
    </section>
  );
}
