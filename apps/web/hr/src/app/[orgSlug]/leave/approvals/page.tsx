import type { WorkflowInboxItem } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { LeaveDecisionForm } from "@/components/leave-decision-form";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { loadMyPermissionKeys } from "@/lib/hr-access";
import { loadLeaveApprovals } from "@/lib/hr-leave-approvals";
import {
  approveLabel,
  canDecline,
  doneNotice,
  LEAVE_APPROVAL_KEY,
} from "@/lib/leave-approval-shared";
import { codeLabel, formatRecordDate } from "@/lib/my-record-format";

export const metadata: Metadata = { title: "Leave approvals" };

export const dynamic = "force-dynamic";

interface LeaveApprovalsProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ done?: string | string[] }>;
}

function daysWords(days: string | null | undefined): string | null {
  if (!days) {
    return null;
  }
  return `${days} ${Number(days) === 1 ? "day" : "days"}`;
}

function describe(item: WorkflowInboxItem): string {
  const who = item.requester_name?.trim() || "A colleague";
  const kind = item.leave_type ? codeLabel(item.leave_type) : "Leave";
  return `${kind} for ${who}`;
}

function when(item: WorkflowInboxItem): string {
  const parts: string[] = [];
  if (item.starts_on && item.ends_on) {
    parts.push(
      `${formatRecordDate(item.starts_on)} to ${formatRecordDate(item.ends_on)}`
    );
  }
  const days = daysWords(item.days);
  if (days) {
    parts.push(days);
  }
  return parts.join(" · ");
}

/**
 * Leave requests waiting for the signed-in person's decision, at
 * `/<orgSlug>/leave/approvals`. The slug is checked first, then the person's
 * keys: without `workflow.instance.action` nothing is read or drawn. The API
 * decides who may act on each request, so a refusal is shown in its words.
 * Return, shift swaps, timesheets, punches and payroll stay in the portal.
 */
export default async function LeaveApprovalsPage({
  params,
  searchParams,
}: LeaveApprovalsProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "leave/approvals");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const notice = doneNotice((await searchParams).done);
  const header = (
    <MyScreenHeader
      count={organisations.length}
      organisationName={organisation.name}
      title="Leave approvals"
    />
  );

  const access = await loadMyPermissionKeys(accessToken);
  if (access.ok && !access.keys.has(LEAVE_APPROVAL_KEY)) {
    return (
      <OrganisationPage account={gate.account}>
        {header}
        <p className="text-muted-foreground">
          Your Barrels HR access does not include approving leave.
        </p>
      </OrganisationPage>
    );
  }
  if (!access.ok) {
    return (
      <OrganisationPage account={gate.account}>
        {header}
        <p className="text-muted-foreground" role="alert">
          We could not check your access just now. Refresh the page to try
          again.
        </p>
      </OrganisationPage>
    );
  }

  const load = await loadLeaveApprovals(accessToken, organisation.id);
  let body = (
    <p className="text-muted-foreground" role="alert">
      We could not load the leave waiting for you just now. Refresh the page to
      try again.
    </p>
  );
  if (!load.ok && load.reason === "not-granted") {
    body = (
      <p className="text-muted-foreground">
        Your Barrels HR access does not include approving leave.
      </p>
    );
  } else if (load.ok && load.items.length === 0) {
    body = (
      <p className="text-muted-foreground">
        No leave is waiting for your approval.
      </p>
    );
  } else if (load.ok) {
    body = (
      <ul
        aria-label="Leave waiting for your approval"
        className="divide-border divide-y rounded-lg border"
      >
        {load.items.map((item) => (
          <li
            className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start sm:justify-between"
            key={`${item.instance_id}:${item.step_id ?? ""}`}
          >
            <div className="space-y-0.5 text-sm">
              <p className="font-medium">{describe(item)}</p>
              <p className="text-muted-foreground">
                {[item.department_name, when(item)].filter(Boolean).join(" · ")}
              </p>
              {item.submitted_at ? (
                <p className="text-muted-foreground">
                  Sent {formatRecordDate(item.submitted_at.slice(0, 10))}
                </p>
              ) : null}
            </div>
            <LeaveDecisionForm
              approveLabel={approveLabel(item)}
              canDecline={canDecline(item)}
              instanceId={item.instance_id}
              label={describe(item)}
              orgSlug={organisation.slug}
            />
          </li>
        ))}
      </ul>
    );
  }

  return (
    <OrganisationPage account={gate.account}>
      {header}
      {notice ? <p role="status">{notice}</p> : null}
      {body}
    </OrganisationPage>
  );
}
