import type { LeaveRequestPublic } from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { DoneMessage } from "@/components/done-message";
import { NoAccess } from "@/components/no-access";
import {
  AllOrganisationsLink,
  NotGrantedOrganisation,
  OrganisationPage,
} from "@/components/organisation-page";
import { formDone } from "@/lib/filed-form-shared";
import { loadMyLeaveRequests } from "@/lib/hr-my-leave";
import { canChangeLeave } from "@/lib/leave-request-state";
import { codeLabel, formatRecordDate } from "@/lib/my-record-format";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import type { QueryValue } from "@/lib/page-query";
import { first } from "@/lib/page-query";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = {
  title: "My leave",
};

export const dynamic = "force-dynamic";

interface MyLeaveProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ done?: QueryValue; sent?: QueryValue }>;
}

const STATUS: Record<
  string,
  { label: string; variant: "solid-success" | "solid-warning" | "solid-light" }
> = {
  DRAFT: { label: "Draft", variant: "solid-light" },
  PENDING: { label: "Waiting for approval", variant: "solid-warning" },
  RETURNED: { label: "Returned to you", variant: "solid-warning" },
  APPROVED: { label: "Approved", variant: "solid-success" },
  REJECTED: { label: "Not approved", variant: "solid-light" },
  CANCELLED: { label: "Cancelled", variant: "solid-light" },
};

function statusOf(request: LeaveRequestPublic) {
  // workflow_status is only set when a workflow instance exists; older rows
  // carry their state in `status` alone.
  const key =
    request.workflow_status ??
    (request.status === "SUBMITTED" ? "PENDING" : request.status);
  return (
    STATUS[key] ?? { label: codeLabel(key), variant: "solid-light" as const }
  );
}

function daysWords(days: string): string {
  const value = Number(days);
  return `${days} ${value === 1 ? "day" : "days"}`;
}

/**
 * The signed-in person's own leave requests in one organisation, at
 * `/<orgSlug>/me/leave`, with a link to the request form (`./new`). Signature
 * and co-approvers are not asked yet (#2273).
 */
export default async function MyLeavePage({
  params,
  searchParams,
}: MyLeaveProps) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const done = formDone(first(query.done), "leave request");
  const session = await requireSession(`/${orgSlug}/me/leave`);
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);

  if (access.state === "unavailable") {
    return (
      <OrganisationPage account={session.userId}>
        <p className="text-muted-foreground" role="alert">
          We could not load this organisation just now. Refresh the page to try
          again.
        </p>
      </OrganisationPage>
    );
  }
  if (access.state === "no-access") {
    return (
      <OrganisationPage account={session.userId}>
        <NoAccess account={session.userId} />
      </OrganisationPage>
    );
  }
  if (access.state === "not-granted") {
    return (
      <OrganisationPage account={session.userId}>
        <NotGrantedOrganisation count={access.organisations.length} />
      </OrganisationPage>
    );
  }

  const { organisation, organisations } = access;
  const load = await loadMyLeaveRequests(session.accessToken, organisation.id);

  if (!load.ok && load.reason === "not-granted") {
    return (
      <OrganisationPage account={session.userId}>
        <NotGrantedOrganisation count={organisations.length} />
      </OrganisationPage>
    );
  }

  return (
    <OrganisationPage account={session.userId}>
      <AllOrganisationsLink count={organisations.length} />
      <header className="space-y-1">
        <p className="text-muted-foreground text-sm font-medium">
          {organisation.name}
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">My leave</h1>
        <div className="flex flex-wrap gap-x-6">
          <Link
            className="inline-flex min-h-11 items-center text-sm font-medium underline-offset-4 hover:underline"
            href={`/${organisation.slug}/me` as Route}
          >
            View my leave balances
          </Link>
          {load.ok ? (
            <Link
              className="inline-flex min-h-11 items-center text-sm font-medium underline-offset-4 hover:underline"
              href={`/${organisation.slug}/me/leave/new` as Route}
            >
              Request leave
            </Link>
          ) : null}
        </div>
      </header>
      {done ? <DoneMessage>{done}</DoneMessage> : null}
      {query.sent === "1" ? (
        <DoneMessage>
          Your leave request was sent and is waiting for approval.
        </DoneMessage>
      ) : null}
      {load.ok ? (
        <Requests
          count={load.list.count}
          orgSlug={organisation.slug}
          requests={load.list.data}
        />
      ) : (
        <Unavailable notEmployed={load.reason === "not-employed"} />
      )}
    </OrganisationPage>
  );
}

function Unavailable({ notEmployed }: { notEmployed: boolean }) {
  if (notEmployed) {
    return (
      <p className="text-muted-foreground">
        You have no current employment record in this organisation.
      </p>
    );
  }
  return (
    <p className="text-muted-foreground" role="alert">
      We could not load your leave requests just now. Refresh the page to try
      again.
    </p>
  );
}

function Requests({
  count,
  orgSlug,
  requests,
}: {
  count: number;
  orgSlug: string;
  requests: LeaveRequestPublic[];
}) {
  return (
    <section aria-labelledby="requests-heading" className="space-y-3">
      <h2 className="text-lg font-semibold" id="requests-heading">
        My requests
      </h2>
      {count > requests.length ? (
        <p className="text-muted-foreground text-sm">
          Showing {requests.length} of {count} requests.
        </p>
      ) : null}
      {requests.length === 0 ? (
        <p className="text-muted-foreground">No leave requests yet.</p>
      ) : (
        <ul
          aria-label="Leave requests"
          className="divide-border divide-y rounded-lg border"
        >
          {requests.map((request) => {
            const status = statusOf(request);
            return (
              <li
                className="flex flex-col gap-1 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
                key={request.id}
              >
                <div className="space-y-0.5">
                  <p className="font-medium">{codeLabel(request.leave_type)}</p>
                  <p className="text-muted-foreground">
                    {formatRecordDate(request.start_date)} to{" "}
                    {formatRecordDate(request.end_date)} ·{" "}
                    {daysWords(request.days_requested)}
                  </p>
                  {request.workflow_status === "RETURNED" &&
                  request.returned_reason ? (
                    <p className="wrap-anywhere">
                      Reason returned: {request.returned_reason}
                    </p>
                  ) : null}
                  {canChangeLeave(request) ? (
                    <Link
                      aria-label={`Change and send ${codeLabel(request.leave_type)} from ${formatRecordDate(request.start_date)}`}
                      className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
                      href={`/${orgSlug}/me/leave/${request.id}` as Route}
                    >
                      Change and send
                    </Link>
                  ) : null}
                </div>
                <Badge variant={status.variant}>{status.label}</Badge>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
