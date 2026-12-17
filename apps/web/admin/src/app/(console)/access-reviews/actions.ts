"use server";

import { isAuthApiError } from "@barrelsgd/auth";
import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { recordAccessReview } from "@/lib/access-reviews-api";
import { isReviewUuid, parseReviewFields } from "@/lib/access-reviews-form";
import { reportError } from "@/lib/report-error";
import { requireGate } from "@/lib/staff-gate";
import { STEP_UP_NOTICE, stepUpRequired } from "@/lib/step-up";

const PATH = "/access-reviews";

function back(code: string): never {
  revalidatePath(PATH);
  redirect(`${PATH}?notice=${code}` as Route);
}

/** The fixed notice for a refused call. Non-API faults are rethrown to error.tsx. */
function noticeForFailure(error: unknown): string {
  if (stepUpRequired(error)) return STEP_UP_NOTICE;
  if (!isAuthApiError(error)) throw error;
  if (error.status === 401) redirect("/signin?sign_in=expired");
  if (error.status === 403) return "review-refused";
  if (error.status === 404 || error.status === 409) return "not-found";
  if (error.status >= 500) reportError(error, "admin-access-reviews");
  return "failed";
}

/** Retain or revoke one assignment. A revoke needs a step-up; retaining does not. */
export async function recordAccessReviewAction(
  formData: FormData
): Promise<void> {
  const gate = await requireGate(PATH);
  if (gate.status !== "staff") redirect("/");
  const assignmentId = formData.get("assignment_id");
  if (typeof assignmentId !== "string" || !isReviewUuid(assignmentId)) {
    back("not-found");
  }
  const parsed = parseReviewFields(formData);
  if (!parsed.ok) back(parsed.notice);
  let notice: string;
  try {
    await recordAccessReview(gate.accessToken, assignmentId, {
      decision: parsed.decision,
      reason: parsed.reason,
    });
    notice = parsed.decision === "REVOKE" ? "revoked" : "retained";
  } catch (error) {
    notice = noticeForFailure(error);
  }
  back(notice);
}
