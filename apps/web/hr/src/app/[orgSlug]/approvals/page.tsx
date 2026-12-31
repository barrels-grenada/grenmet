import type { WorkflowInboxItem } from "@barrelsgd/api-client";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { DecisionForm } from "@/components/approval-forms";
import { openApprovals } from "@/components/approval-gate";
import { DoneMessage } from "@/components/done-message";
import { MyScreenHeader } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { env } from "@/env";
import { portalHref } from "@/lib/advanced-links";
import {
  approveLabel,
  canDecline,
  describeRequest,
  doneNotice,
  isPayroll,
  PUNCH_KEYS,
  requestDates,
  stepWords,
} from "@/lib/approval-shared";
import { grenadaDay } from "@/lib/approval-time";
import { loadApprovals } from "@/lib/hr-approvals";
import type { HrLoad } from "@/lib/hr-load";
import { formatRecordDate } from "@/lib/my-record-format";

export const metadata: Metadata = { title: "Approvals" };

export const dynamic = "force-dynamic";

const LINK_CLASS =
  "inline-flex min-h-11 min-w-11 items-center font-medium underline underline-offset-4";

interface ApprovalsProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ done?: string | string[] }>;
}

/**
 * Every request that waits for the signed-in person's decision, at
 * `/<orgSlug>/approvals`. The slug is checked first, then the person's keys: without
 * `workflow.instance.action` nothing is read or drawn. Leave says all there is to know,
 * so it is decided here; the other kinds open first. The API decides who may act on
 * each request.
 */
export default async function ApprovalsPage({
  params,
  searchParams,
}: ApprovalsProps) {
  const { orgSlug } = await params;
  const gate = await openApprovals(orgSlug, "approvals", "Approvals");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, keys, organisation, organisations } = gate;
  const notice = doneNotice((await searchParams).done);
  const load = await loadApprovals(accessToken, organisation.id);
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Approvals"
      >
        {PUNCH_KEYS.some((key) => keys.has(key)) ? (
          <Link
            className={LINK_CLASS}
            href={`/${organisation.slug}/approvals/punches` as Route}
          >
            Phone punches
          </Link>
        ) : null}
      </MyScreenHeader>
      {notice ? <DoneMessage>{notice}</DoneMessage> : null}
      <Requests load={load} orgSlug={organisation.slug} />
    </OrganisationPage>
  );
}

function Requests({
  load,
  orgSlug,
}: {
  load: HrLoad<WorkflowInboxItem[]>;
  orgSlug: string;
}) {
  if (!load.ok) {
    return load.reason === "not-granted" ? (
      <p className="text-muted-foreground">
        Your Barrels HR access does not include approving requests.
      </p>
    ) : (
      <p className="text-muted-foreground" role="alert">
        We could not load the requests waiting for you just now. Refresh the
        page to try again.
      </p>
    );
  }
  if (load.value.length === 0) {
    return (
      <p className="text-muted-foreground">
        Nothing is waiting for your approval.
      </p>
    );
  }
  return (
    <ul
      aria-label="Requests waiting for your approval"
      className="divide-border divide-y rounded-lg border"
    >
      {load.value.map((item) => (
        <li
          className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start sm:justify-between"
          key={`${item.instance_id}:${item.step_id ?? ""}`}
        >
          <Summary item={item} />
          <Decide item={item} orgSlug={orgSlug} />
        </li>
      ))}
    </ul>
  );
}

function Summary({ item }: { item: WorkflowInboxItem }) {
  const step = stepWords(item);
  return (
    <div className="min-w-0 space-y-0.5 text-sm wrap-anywhere">
      <p className="font-medium">{describeRequest(item)}</p>
      <p className="text-muted-foreground">
        {[item.department_name, requestDates(item)].filter(Boolean).join(" · ")}
      </p>
      {item.submitted_at ? (
        <p className="text-muted-foreground">
          Sent {formatRecordDate(grenadaDay(item.submitted_at))}
        </p>
      ) : null}
      {step ? <p className="text-muted-foreground">{step}</p> : null}
    </div>
  );
}

function Decide({
  item,
  orgSlug,
}: {
  item: WorkflowInboxItem;
  orgSlug: string;
}) {
  const label = describeRequest(item);
  if (isPayroll(item)) {
    const href = portalHref(
      env.GAA_ADMIN_APP_URL,
      `/hr/payroll/${item.entity_id}`
    );
    return href ? (
      <a className={LINK_CLASS} href={href}>
        Open in payroll
      </a>
    ) : null;
  }
  const open = (
    <Link
      aria-label={`Open ${label}`}
      className={LINK_CLASS}
      href={
        `/${orgSlug}/approvals/${item.instance_id}${item.step_id ? `?step=${item.step_id}` : ""}` as Route
      }
    >
      {item.workflow_type === "LEAVE_REQUEST" ? "Return it" : "Open"}
    </Link>
  );
  if (item.workflow_type !== "LEAVE_REQUEST") {
    return open;
  }
  return (
    <div className="grid gap-1">
      <DecisionForm
        approveLabel={approveLabel(item)}
        canDecline={canDecline(item)}
        orgSlug={orgSlug}
        request={{
          instanceId: item.instance_id,
          label,
          sentAt: item.submitted_at ?? "",
          stepId: item.step_id ?? "",
        }}
      />
      {canDecline(item) ? <div>{open}</div> : null}
    </div>
  );
}
