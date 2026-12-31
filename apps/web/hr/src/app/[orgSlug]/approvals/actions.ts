"use server";

import type { WorkflowInboxItem } from "@barrelsgd/api-client";
import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { RuleState } from "@/components/rule-reason";
import { canDecline, isPayroll, NOTE_MAX } from "@/lib/approval-shared";
import type { Decision } from "@/lib/hr-approvals";
import { decide, findApproval, loadApprovals } from "@/lib/hr-approvals";
import { formText, openAction, refused } from "@/lib/organisation-action";
import { ruleReasonProblem } from "@/lib/rule-write";

const NO_ACCESS = "You cannot decide requests in this organisation.";
const UNAVAILABLE = "We could not check this just now. Try again.";
const NOT_FOUND =
  "This request is no longer waiting for you. Refresh the page to see what is.";

const CHANGED =
  "This request was changed and sent again after you opened it. Refresh the page and read it once more.";

const DONE: Record<Decision, string> = {
  APPROVE: "approved",
  REJECT: "declined",
  RETURN: "returned",
};

function isDecision(value: string): value is Decision {
  return Object.hasOwn(DONE, value);
}

/** What is wrong with the words that came with the decision, or null. */
function noteProblem(decision: Decision, note: string) {
  if (decision === "RETURN" && !note) {
    return "Say what the author should change.";
  }
  if (note.length > NOTE_MAX) {
    return `Keep it to ${NOTE_MAX} characters.`;
  }
  return null;
}

/** Why this decision can't be taken on this request as it is now, or null. */
function whyNot(item: WorkflowInboxItem, decision: Decision, sentAt: string) {
  if (sentAt !== (item.submitted_at ?? "")) {
    return CHANGED;
  }
  if (isPayroll(item)) {
    return "Payroll is decided on the payroll page.";
  }
  if (decision !== "APPROVE" && !canDecline(item)) {
    return "This step can only be marked as done.";
  }
  return null;
}

/**
 * Approve, decline or return one request. The slug is re-checked and the request must
 * be one of this organisation's own, read from the inbox now; the step comes from that
 * read and the form can only pick among the person's own. The API decides whether the
 * person may act. An approval that breaks roster rules comes back with the rules.
 */
export async function decideRequestAction(
  orgSlug: string,
  previous: RuleState,
  data: FormData
): Promise<RuleState> {
  const opened = await openAction(orgSlug, "approvals", data, NO_ACCESS);
  const decision = formText(data, "decision");
  // The box with a typed reason is only on the page while its rules are.
  const fail = (message: string): RuleState => ({
    ...refused(message),
    rules: decision === "APPROVE" ? previous.rules : undefined,
  });
  if (!opened.ok) {
    return fail(opened.state.message);
  }
  if (!isDecision(decision)) {
    return refused("Choose what to do with this request.");
  }
  const note = decision === "RETURN" ? formText(data, "note") : "";
  const ruleReason =
    decision === "APPROVE" ? formText(data, "rule_reason") : "";
  const problem = noteProblem(decision, note);
  if (problem) {
    return fail(problem);
  }
  const reasonProblem = ruleReasonProblem(ruleReason, previous);
  if (reasonProblem) {
    return reasonProblem;
  }
  const { accessToken, organisation } = opened;
  const load = await loadApprovals(accessToken, organisation.id);
  if (!load.ok) {
    return fail(load.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS);
  }
  const item = findApproval(
    load.value,
    formText(data, "instance_id"),
    formText(data, "step_id")
  );
  if (!item) {
    return fail(NOT_FOUND);
  }
  const reasonNot = whyNot(item, decision, formText(data, "sent_at"));
  if (reasonNot) {
    return fail(reasonNot);
  }
  const outcome = await decide(accessToken, item, {
    action: decision,
    note,
    ruleReason,
  });
  if (!outcome.ok) {
    return fail(outcome.reason === "refused" ? outcome.message : UNAVAILABLE);
  }
  if (outcome.value.rules.length > 0) {
    return {
      message:
        "Nothing is saved yet. This breaks the roster rules below. You can still approve it when you give a reason.",
      rules: outcome.value.rules,
      status: "error",
    };
  }
  revalidatePath(`/${organisation.slug}/approvals`);
  revalidatePath(`/${organisation.slug}`);
  // The request is gone after this, so the confirmation rides on the address.
  const done =
    decision === "APPROVE" && item.purpose === "RECORDING"
      ? "marked"
      : DONE[decision];
  redirect(`/${organisation.slug}/approvals?done=${done}` as Route);
}
