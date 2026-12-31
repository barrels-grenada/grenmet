import type { ReactNode } from "react";
import { coApproverChoices } from "@/components/leave-form-body";
import { loadCoApproverChoices } from "@/lib/hr-co-approvers";
import type { loadMyEmployment } from "@/lib/hr-me-employment";
import { loadMySignature } from "@/lib/hr-my-signature";
import { signatureChoice } from "@/lib/signature-choice";

type EmploymentLoad = Awaited<ReturnType<typeof loadMyEmployment>>;

/** The department the person files forms for, or why they cannot file one (`problem`). */
export function filingDepartment(
  load: EmploymentLoad,
  a: string
): { id: string; name: string } | { problem: ReactNode } {
  if (!load.ok) {
    return { problem: <EmploymentProblem a={a} reason={load.reason} /> };
  }
  const { department_id: id, department_name: name } = load.employment;
  return id
    ? { id, name: name ?? "" }
    : {
        problem: (
          <p className="text-muted-foreground">
            Your employment record has no department yet, so you cannot file {a}
            . Ask HR to add one.
          </p>
        ),
      };
}

function EmploymentProblem({
  a,
  reason,
}: {
  a: string;
  reason: "not-employed" | "not-granted" | "unavailable";
}) {
  if (reason === "unavailable") {
    return (
      <p className="text-muted-foreground" role="alert">
        We could not load your employment record just now. Refresh the page to
        try again.
      </p>
    );
  }
  return (
    <p className="text-muted-foreground">
      {reason === "not-granted"
        ? `You cannot file ${a} in this organisation.`
        : `You have no current employment record in this organisation, so you cannot file ${a} here.`}
    </p>
  );
}

/** Who can be named to approve first, and the signature to sign with. */
export async function signingChoices(
  accessToken: string,
  departmentId: string,
  userId: string
) {
  const [signature, colleagues] = await Promise.all([
    loadMySignature(accessToken),
    loadCoApproverChoices(accessToken, departmentId, userId),
  ]);
  return {
    coApprovers: coApproverChoices(colleagues),
    signature: signatureChoice(signature),
  };
}

/** In place of a form that cannot be opened to change it. */
export function CannotChange({
  failed,
  moved,
  noun,
}: {
  failed: boolean;
  /** It belongs to a department the person no longer works in. */
  moved: boolean;
  noun: string;
}) {
  if (failed) {
    return (
      <p className="text-muted-foreground" role="alert">
        We could not load this {noun} just now. Refresh the page to try again.
      </p>
    );
  }
  return (
    <p className="text-muted-foreground">
      {moved
        ? `This ${noun} belongs to a department you no longer work in, so it cannot be sent from here. Write a new one.`
        : `This ${noun} cannot be changed here. It may have been sent already.`}
    </p>
  );
}
