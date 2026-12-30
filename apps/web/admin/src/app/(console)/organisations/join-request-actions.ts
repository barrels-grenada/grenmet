"use server";

import { isAuthApiError } from "@barrelsgd/auth";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { decideJoinRequest } from "@/lib/api";
import type { JoinNoticeCode } from "@/lib/join-request-form";
import { joinNoticeForError, parseJoinAnswer } from "@/lib/join-request-form";
import { reportError } from "@/lib/report-error";
import { requireGate } from "@/lib/staff-gate";
import { STEP_UP_NOTICE, stepUpRequired } from "@/lib/step-up";

// Same pattern as member-actions.ts: re-check the gate, validate, proxy to FastAPI
// (which owns every rule, the email and the audit), redirect with a fixed code.

function done(notice: JoinNoticeCode): never {
  revalidatePath("/organisations");
  redirect(`/organisations?notice=${notice}`);
}

export async function answerJoinRequestAction(
  formData: FormData
): Promise<never> {
  const gate = await requireGate("/organisations");
  if (gate.status !== "staff") redirect("/");
  const answer = parseJoinAnswer(formData);
  if (!answer) return done("join-invalid");
  try {
    await decideJoinRequest(gate.accessToken, answer.id, answer.accept);
  } catch (error) {
    if (stepUpRequired(error)) {
      redirect(`/organisations?notice=${STEP_UP_NOTICE}`);
    }
    if (!isAuthApiError(error)) throw error;
    if (error.status === 401) redirect("/signin?sign_in=expired");
    const mapped = joinNoticeForError(error.status, error.detail);
    if (!mapped.known) reportError(error, "admin-join-requests");
    return done(mapped.code);
  }
  return done(answer.accept ? "join-accepted" : "join-declined");
}
