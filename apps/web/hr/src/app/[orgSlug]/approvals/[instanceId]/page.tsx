import type { Metadata } from "next";
import {
  ApprovalDetailsView,
  RequestFacts,
} from "@/components/approval-details";
import { DecisionForm, ReturnForm } from "@/components/approval-forms";
import { openApprovals } from "@/components/approval-gate";
import { MyScreenHeader } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink } from "@/components/setup-screen";
import {
  approveLabel,
  describeRequest,
  isPayroll,
  offersDecision,
  requestDates,
  stepWords,
} from "@/lib/approval-shared";
import { grenadaTime } from "@/lib/approval-time";
import {
  findApproval,
  loadApprovalDetails,
  loadApprovals,
} from "@/lib/hr-approvals";

export const metadata: Metadata = { title: "Request" };

export const dynamic = "force-dynamic";

interface RequestProps {
  params: Promise<{ instanceId: string; orgSlug: string }>;
  searchParams: Promise<{ step?: string | string[] }>;
}

/**
 * One request with what there is to read before deciding, at
 * `/<orgSlug>/approvals/<instanceId>`. It is taken from the person's own inbox of this
 * organisation, so an address of somebody else's request shows nothing.
 */
export default async function RequestPage({
  params,
  searchParams,
}: RequestProps) {
  const { instanceId, orgSlug } = await params;
  const gate = await openApprovals(orgSlug, "approvals", "Request");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, keys, organisation, organisations } = gate;
  const { step } = await searchParams;
  const load = await loadApprovals(accessToken, organisation.id);
  const item = load.ok
    ? findApproval(
        load.value,
        instanceId,
        typeof step === "string" ? step : undefined
      )
    : undefined;
  const shown = item && !isPayroll(item) ? item : undefined;
  const details = shown ? await loadApprovalDetails(accessToken, shown) : null;
  const request = shown && {
    instanceId: shown.instance_id,
    label: describeRequest(shown),
    sentAt: shown.submitted_at ?? "",
    stepId: shown.step_id ?? "",
  };
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title={shown ? describeRequest(shown) : "Request"}
      >
        <BackLink href={`/${organisation.slug}/approvals`}>
          Back to approvals
        </BackLink>
      </MyScreenHeader>
      {shown && request ? (
        <>
          <div className="space-y-0.5 text-sm">
            {[
              shown.department_name,
              requestDates(shown),
              shown.submitted_at && `Sent ${grenadaTime(shown.submitted_at)}`,
              stepWords(shown),
            ]
              .filter(Boolean)
              .map((line) => (
                <p key={line}>{line}</p>
              ))}
          </div>
          <RequestFacts facts={shown.facts} />
          {details ? <ApprovalDetailsView details={details} /> : null}
          <DecisionForm
            approveLabel={approveLabel(shown)}
            canApprove={offersDecision(shown, "APPROVE", keys)}
            canDecline={offersDecision(shown, "REJECT", keys)}
            orgSlug={organisation.slug}
            request={request}
          />
          {offersDecision(shown, "RETURN", keys) ? (
            <ReturnForm orgSlug={organisation.slug} request={request} />
          ) : null}
        </>
      ) : (
        <NotWaiting failed={!load.ok && load.reason === "unavailable"} />
      )}
    </OrganisationPage>
  );
}

function NotWaiting({ failed }: { failed: boolean }) {
  return failed ? (
    <p className="text-muted-foreground" role="alert">
      We could not load this request just now. Refresh the page to try again.
    </p>
  ) : (
    <p className="text-muted-foreground">
      This request is not waiting for you. It may have been decided already.
    </p>
  );
}
