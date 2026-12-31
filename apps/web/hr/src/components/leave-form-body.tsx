import type { LeaveRequestPublic } from "@barrelsgd/api-client";
import type { SignatureChoice } from "@/components/leave-request-form";
import { LeaveRequestForm } from "@/components/leave-request-form";
import type { CoApproverLoad } from "@/lib/hr-co-approvers";
import { loadCoApproverChoices } from "@/lib/hr-co-approvers";
import type { loadMyEmployment } from "@/lib/hr-me-employment";
import { loadMySignature } from "@/lib/hr-my-signature";
import type { HrSession } from "@/lib/session";

type MyEmploymentLoad = Awaited<ReturnType<typeof loadMyEmployment>>;

/** The leave form with everything it asks the API for, or why it cannot be shown. */
export async function leaveFormBody({
  load,
  orgSlug,
  request,
  session,
}: {
  load: MyEmploymentLoad;
  orgSlug: string;
  /** The returned or unsent request to change; absent for a new one. */
  request?: LeaveRequestPublic;
  session: Pick<HrSession, "accessToken" | "userId">;
}) {
  if (!load.ok) {
    if (load.reason === "not-employed") {
      return (
        <p className="text-muted-foreground">
          You have no current employment record in this organisation, so you
          cannot request leave here.
        </p>
      );
    }
    return (
      <p className="text-muted-foreground" role="alert">
        We could not load your employment record just now. Refresh the page to
        try again.
      </p>
    );
  }
  if (!load.employment.department_id) {
    return (
      <p className="text-muted-foreground">
        Your employment record has no department yet, so you cannot request
        leave. Ask HR to add one.
      </p>
    );
  }
  const [signatureLoad, coApproverLoad] = await Promise.all([
    loadMySignature(session.accessToken),
    loadCoApproverChoices(
      session.accessToken,
      load.employment.department_id,
      session.userId
    ),
  ]);
  return (
    <LeaveRequestForm
      coApprovers={coApproverChoices(coApproverLoad)}
      departmentName={load.employment.department_name}
      noteRequiredTypes={load.employment.leave_note_required_types}
      orgSlug={orgSlug}
      request={request}
      signature={signatureChoice(signatureLoad)}
      signatureHref={`/${orgSlug}/me/signature`}
    />
  );
}

function signatureChoice(
  load: Awaited<ReturnType<typeof loadMySignature>>
): SignatureChoice {
  if (!load.ok) {
    return { state: "unavailable" };
  }
  if (!load.signature) {
    return { state: "missing" };
  }
  return {
    state: "saved",
    imageDataUrl: load.signature.image_data_url,
    version: load.signature.version,
  };
}

function coApproverChoices(load: CoApproverLoad) {
  if (load.ok) {
    return { state: "ready" as const, choices: load.choices };
  }
  return { state: load.reason };
}
