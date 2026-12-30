"use server";

import { revalidatePath } from "next/cache";
import type { AddTrainingState } from "@/lib/add-training-state";
import { createTrainingRecord } from "@/lib/hr-training";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requirePageSession } from "@/lib/page-session";

const NO_ACCESS = "You cannot add training records in this organisation.";
const RESULTS = new Set(["completed", "attended", "failed"]);
const DATE = /^\d{4}-\d{2}-\d{2}$/u;

function text(data: FormData, key: string): string {
  const raw = data.get(key);
  return typeof raw === "string" ? raw.trim() : "";
}

/**
 * Add a training record. The organisation comes from the checked slug; the
 * API checks that the person is in it and that the caller may add training
 * for that person's department.
 */
export async function addTrainingRecordAction(
  orgSlug: string,
  userId: string,
  _previous: AddTrainingState,
  data: FormData
): Promise<AddTrainingState> {
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/training`,
    data
  );
  if (refusal) {
    return { status: "error", message: refusal };
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return { status: "error", message: NO_ACCESS };
  }
  const completedOn = text(data, "completed_on");
  const expiresOn = text(data, "expires_on");
  const result = text(data, "result");
  const course = text(data, "course_name");
  const provider = text(data, "provider");
  if (
    !(course && provider && RESULTS.has(result) && DATE.test(completedOn)) ||
    (expiresOn &&
      (!DATE.test(expiresOn) ||
        expiresOn < completedOn ||
        result !== "completed"))
  ) {
    return {
      status: "error",
      message:
        "Enter the course, provider, date and result. An expiry date needs a completed result and cannot be before the date.",
    };
  }
  const outcome = await createTrainingRecord(session.accessToken, {
    organisation_id: access.organisation.id,
    user_id: userId,
    course_name: course,
    provider,
    completed_on: completedOn,
    result,
    expires_on: expiresOn || null,
    notes: text(data, "notes") || null,
  });
  if (outcome.ok) {
    revalidatePath(`/${orgSlug}/training`);
    return { status: "done", message: "Training record added." };
  }
  if (outcome.reason === "refused") {
    return { status: "error", message: outcome.message };
  }
  if (outcome.reason === "invalid") {
    return {
      status: "error",
      message: "Check the training details and try again.",
    };
  }
  return {
    status: "error",
    message: "We could not save this training record just now. Try again.",
  };
}
