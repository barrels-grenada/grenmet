import type { PayPeriodPublic } from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { DoneMessage } from "@/components/done-message";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { PageLinks } from "@/components/page-links";
import { OpenPeriodForm, PayCalendarForm } from "@/components/pay-period-forms";
import {
  PayrollNav,
  PayrollReadProblem,
  PayrollSection,
} from "@/components/payroll-config";
import { grenadaDay } from "@/lib/approval-time";
import { loadMyPermissionKeys } from "@/lib/hr-access";
import { loadPayPeriods, PAY_PERIODS_PER_PAGE } from "@/lib/hr-payroll-periods";
import { loadPayCalendars, loadPayDepartments } from "@/lib/hr-payroll-work";
import { formatRecordDate } from "@/lib/my-record-format";
import type { QueryValue } from "@/lib/page-query";
import { first, hrefWith, pickPage } from "@/lib/page-query";
import { PERIOD_STATUS, suggestStart } from "@/lib/pay-period-shared";

export const metadata: Metadata = {
  title: "Payroll",
};

export const dynamic = "force-dynamic";

interface PayrollProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ done?: QueryValue; page?: QueryValue }>;
}

/**
 * Pay periods at `/<orgSlug>/payroll`: the list, a new pay calendar while there is none,
 * and a new period. FastAPI decides who may list and open them; the page shows no
 * amounts. Whoever does not hold the preparing key is not offered the forms.
 */
export default async function PayrollPage({
  params,
  searchParams,
}: PayrollProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "payroll");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const query = await searchParams;
  const page = pickPage(query.page);
  const [load, access] = await Promise.all([
    loadPayPeriods(accessToken, organisation.id, page),
    loadMyPermissionKeys(accessToken),
  ]);
  const canPrepare =
    access.ok &&
    (access.superuser === true || access.keys.has("hr.payroll.prepare"));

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
      {first(query.done) === "calendar" ? (
        <DoneMessage>The pay calendar is made. Open a period next.</DoneMessage>
      ) : null}
      {load.ok ? (
        <>
          <Periods
            orgSlug={organisation.slug}
            page={page}
            periods={load.periods}
            total={load.total}
          />
          {canPrepare && page === 1 ? (
            <NewPeriod
              organisationId={organisation.id}
              orgSlug={organisation.slug}
              periods={load.periods}
              token={accessToken}
            />
          ) : null}
        </>
      ) : (
        <Unavailable notGranted={load.reason === "not-granted"} />
      )}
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

/** A pay calendar when there is none yet, else the next period of one. */
async function NewPeriod({
  organisationId,
  orgSlug,
  periods,
  token,
}: {
  organisationId: string;
  orgSlug: string;
  periods: PayPeriodPublic[];
  token: string;
}) {
  const calendars = await loadPayCalendars(token, organisationId);
  if (!calendars.ok) {
    return (
      <PayrollReadProblem reason={calendars.reason} what="The pay calendars" />
    );
  }
  if (calendars.data.data.length > 0) {
    const today = grenadaDay(new Date().toISOString());
    return (
      <PayrollSection id="new-period-heading" title="Open a pay period">
        <OpenPeriodForm
          calendars={calendars.data.data.map((calendar) => ({
            fortnightly: calendar.frequency === "FORTNIGHTLY",
            id: calendar.id,
            name: calendar.name,
            start: suggestStart(calendar, periods, today),
          }))}
          orgSlug={orgSlug}
        />
      </PayrollSection>
    );
  }
  const departments = await loadPayDepartments(token, organisationId);
  return (
    <PayrollSection id="new-calendar-heading" title="Make a pay calendar">
      <p className="text-muted-foreground text-sm">
        There is none yet. A calendar says how often people are paid and which
        department approves the periods.
      </p>
      {departments.ok ? (
        <PayCalendarForm
          departments={departments.data.data.map((item) => ({
            id: item.department_id,
            name: item.department_name,
          }))}
          orgSlug={orgSlug}
        />
      ) : (
        <PayrollReadProblem
          reason={departments.reason}
          what="The departments"
        />
      )}
    </PayrollSection>
  );
}

function Periods({
  orgSlug,
  page,
  periods,
  total,
}: {
  orgSlug: string;
  page: number;
  periods: PayPeriodPublic[];
  total: number;
}) {
  return (
    <section aria-labelledby="periods-heading" className="space-y-3">
      <h2 className="text-lg font-semibold" id="periods-heading">
        Pay periods
      </h2>
      {periods.length === 0 && page === 1 ? (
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
      <PageLinks
        hrefFor={(target) =>
          hrefWith(`/${orgSlug}/payroll`, { page: String(target) })
        }
        label="Pages of pay periods"
        page={page}
        pages={Math.ceil(total / PAY_PERIODS_PER_PAGE)}
      />
    </section>
  );
}
