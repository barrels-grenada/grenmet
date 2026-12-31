import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink } from "@/components/setup-screen";
import { TimesheetForm } from "@/components/timesheet-forms";
import { today, weekOf } from "@/lib/grenada-week";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { loadMySignature } from "@/lib/hr-my-signature";
import { loadPlannedShifts } from "@/lib/hr-timesheet-write";
import { signatureChoice } from "@/lib/signature-choice";
import { periodProblem, plannedLine } from "@/lib/timesheet-shared";

export const metadata: Metadata = { title: "New time sheet" };

export const dynamic = "force-dynamic";

interface NewTimesheetProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ from?: string | string[]; to?: string | string[] }>;
}

const text = (value: string | string[] | undefined) =>
  typeof value === "string" ? value : "";

/**
 * The official time sheet at `/<orgSlug>/me/timesheets/new`. The period is in the
 * address (`?from=&to=`), this week when it is missing, and the person's own published
 * shifts of that period are filled in.
 */
export default async function NewTimesheetPage({
  params,
  searchParams,
}: NewTimesheetProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "me/timesheets/new");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const asked = await searchParams;
  const week = weekOf(today());
  const from = text(asked.from) || week.from;
  const to = text(asked.to) || week.to;
  const problem = periodProblem(from, to);
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="New time sheet"
      >
        <BackLink href={`/${organisation.slug}/me/timesheets`}>
          Back to my timesheets
        </BackLink>
      </MyScreenHeader>
      <form className="flex flex-wrap items-end gap-3" method="get">
        <label className="grid gap-1" htmlFor="period-from">
          First day
          <Input
            className="min-h-11"
            defaultValue={from}
            id="period-from"
            key={from}
            name="from"
            required
            type="date"
          />
        </label>
        <label className="grid gap-1" htmlFor="period-to">
          Last day
          <Input
            className="min-h-11"
            defaultValue={to}
            id="period-to"
            key={to}
            name="to"
            required
            type="date"
          />
        </label>
        <Button className="min-h-11" type="submit" variant="outline">
          Show these days
        </Button>
      </form>
      {problem ? (
        <p role="alert">{problem}</p>
      ) : (
        await Sheet({
          accessToken,
          from,
          organisation,
          to,
        })
      )}
    </OrganisationPage>
  );
}

const EMPLOYMENT_WORDS = {
  "not-employed":
    "You have no current employment record in this organisation, so you cannot send a time sheet here.",
  "not-granted": "You cannot send a time sheet in this organisation.",
} as const;

/** The form for one valid period, or why there is none. */
async function Sheet({
  accessToken,
  from,
  organisation,
  to,
}: {
  accessToken: string;
  from: string;
  organisation: { id: string; slug: string };
  to: string;
}) {
  const [employment, planned, signature] = await Promise.all([
    loadMyEmployment(accessToken, organisation.id),
    loadPlannedShifts(accessToken, from, to),
    loadMySignature(accessToken),
  ]);
  if (!employment.ok && employment.reason !== "unavailable") {
    return <p>{EMPLOYMENT_WORDS[employment.reason]}</p>;
  }
  if (!planned.ok && planned.reason === "not-granted") {
    return <p>{EMPLOYMENT_WORDS["not-granted"]}</p>;
  }
  if (!(employment.ok && planned.ok)) {
    return (
      <p role="alert">
        We could not load your shifts just now. Refresh the page to try again.
      </p>
    );
  }
  if (!employment.employment.department_id) {
    return (
      <p>
        Your employment record has no department yet, so you cannot send a time
        sheet. Ask HR to add one.
      </p>
    );
  }
  return (
    <>
      <p className="max-w-xl text-sm">
        {planned.value.length > 0
          ? "Your published shifts are filled in with the planned hours. Change them to what you worked."
          : "You have no published shifts on these days. Add the days you worked."}
      </p>
      <TimesheetForm
        departmentName={employment.employment.department_name}
        from={from}
        key={`${from}:${to}`}
        lines={planned.value.map(plannedLine)}
        orgSlug={organisation.slug}
        signature={signatureChoice(signature)}
        signatureHref={`/${organisation.slug}/me/signature`}
        to={to}
      />
    </>
  );
}
