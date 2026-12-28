import type { TimesheetPublic } from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import {
  NotGrantedOrganisation,
  OrganisationPage,
} from "@/components/organisation-page";
import { loadMyTimesheets } from "@/lib/hr-my-timesheets";
import { codeLabel, formatRecordDate } from "@/lib/my-record-format";

export const metadata: Metadata = {
  title: "My timesheets",
};

export const dynamic = "force-dynamic";

interface MyTimesheetsProps {
  params: Promise<{ orgSlug: string }>;
}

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
 * The signed-in person's own timesheets at `/<orgSlug>/me/timesheets`
 * (read only). The API route has no organisation filter and returns the
 * caller's own records only.
 */
export default async function MyTimesheetsPage({ params }: MyTimesheetsProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "me/timesheets");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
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
      />
      {load.ok ? (
        <Timesheets count={load.list.count} timesheets={load.list.data} />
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
  timesheets,
}: {
  count: number;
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
            return (
              <li
                className="flex flex-col gap-1 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
                key={sheet.id}
              >
                <p className="font-medium">
                  {formatRecordDate(sheet.period_start)} to{" "}
                  {formatRecordDate(sheet.period_end)}
                </p>
                <Badge variant={status.variant}>{status.label}</Badge>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
