import type { TimesheetPublic } from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { DoneMessage } from "@/components/done-message";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import {
  NotGrantedOrganisation,
  OrganisationPage,
} from "@/components/organisation-page";
import { DeleteDraftForm } from "@/components/timesheet-forms";
import { loadMyTimesheets } from "@/lib/hr-my-timesheets";
import { codeLabel, formatRecordDate } from "@/lib/my-record-format";

export const metadata: Metadata = {
  title: "My timesheets",
};

export const dynamic = "force-dynamic";

interface MyTimesheetsProps {
  params: Promise<{ orgSlug: string }>;
  searchParams?: Promise<{ done?: string | string[] }>;
}

const LINK_CLASS =
  "inline-flex min-h-11 items-center font-medium underline underline-offset-4";

/** Fixed wording for `?done=`; anything else in the address is ignored. */
const DONE: Record<string, string> = {
  deleted: "Draft deleted.",
  sent: "Your time sheet was sent for approval.",
};

const STATUS: Record<
  string,
  { label: string; variant: "solid-success" | "solid-warning" | "solid-light" }
> = {
  DRAFT: { label: "Draft", variant: "solid-light" },
  SUBMITTED: { label: "Waiting for approval", variant: "solid-warning" },
  RETURNED: { label: "Returned to you", variant: "solid-warning" },
  APPROVED: { label: "Approved", variant: "solid-success" },
  REJECTED: { label: "Not approved", variant: "solid-light" },
};

/**
 * The signed-in person's own timesheets at `/<orgSlug>/me/timesheets`, with the ways
 * to a new one and to the times of each shift. A draft can be deleted. The API route has no organisation filter and returns the
 * caller's own records only.
 */
export default async function MyTimesheetsPage({
  params,
  searchParams,
}: MyTimesheetsProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "me/timesheets");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const asked = (await searchParams)?.done;
  const done =
    typeof asked === "string" && Object.hasOwn(DONE, asked)
      ? DONE[asked]
      : null;
  const load = await loadMyTimesheets(accessToken);

  if (!load.ok && load.reason === "not-granted") {
    return (
      <OrganisationPage account={gate.account}>
        <NotGrantedOrganisation count={organisations.length} />
      </OrganisationPage>
    );
  }

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="My timesheets"
      >
        <div className="flex flex-wrap gap-x-4">
          <Link
            className={LINK_CLASS}
            href={`/${organisation.slug}/me/attendance` as Route}
          >
            Record my shifts
          </Link>
          <Link
            className={LINK_CLASS}
            href={`/${organisation.slug}/me/timesheets/new` as Route}
          >
            New time sheet
          </Link>
        </div>
      </MyScreenHeader>
      {done ? <DoneMessage>{done}</DoneMessage> : null}
      {load.ok ? (
        <Timesheets
          count={load.list.count}
          orgSlug={organisation.slug}
          timesheets={load.list.data}
        />
      ) : (
        <p className="text-muted-foreground" role="alert">
          We could not load your timesheets just now. Refresh the page to try
          again.
        </p>
      )}
    </OrganisationPage>
  );
}

function Timesheets({
  count,
  orgSlug,
  timesheets,
}: {
  count: number;
  orgSlug: string;
  timesheets: TimesheetPublic[];
}) {
  return (
    <section aria-labelledby="timesheets-heading" className="space-y-3">
      <h2 className="text-lg font-semibold" id="timesheets-heading">
        Pay periods
      </h2>
      <p className="text-muted-foreground text-sm">
        These are all your own timesheets, whichever organisation you are
        viewing.
      </p>
      {count > timesheets.length ? (
        <p className="text-muted-foreground text-sm">
          Showing {timesheets.length} of {count} timesheets.
        </p>
      ) : null}
      {timesheets.length === 0 ? (
        <p className="text-muted-foreground">No timesheets yet.</p>
      ) : (
        <ul
          aria-label="Timesheets"
          className="divide-border divide-y rounded-lg border"
        >
          {timesheets.map((sheet) => {
            const status = STATUS[sheet.status] ?? {
              label: codeLabel(sheet.status),
              variant: "solid-light" as const,
            };
            const dates = `${formatRecordDate(sheet.period_start)} to ${formatRecordDate(sheet.period_end)}`;
            return (
              <li
                className="flex flex-col gap-1 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
                key={sheet.id}
              >
                <p className="font-medium">{dates}</p>
                <div className="flex flex-wrap items-center gap-3">
                  <Badge variant={status.variant}>{status.label}</Badge>
                  {sheet.status === "DRAFT" ? (
                    <DeleteDraftForm
                      label={dates}
                      orgSlug={orgSlug}
                      timesheetId={sheet.id}
                    />
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
