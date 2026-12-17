"use server";

import { randomUUID } from "node:crypto";
import type { ClockResult } from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import { clockAtSite } from "@/lib/hr-clock";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requireSession } from "@/lib/session";

export interface ClockState {
  message: string;
  /** The key for the next punch. A new one after each answer, so a second punch is never a replay. */
  nextKey?: string;
  result?: ClockResult;
  status: "idle" | "done" | "error";
}

const NO_ACCESS = "You cannot clock in for this organisation.";
const TRY_AGAIN = "Could not record your clock-in. Try again.";
const KEY_RE = /^[A-Za-z0-9._:-]{8,100}$/u;

function newKey(): string {
  return `clock-${randomUUID()}`;
}

/**
 * Clock in or out. The slug is checked against the person's own organisations
 * first; the API decides the shift, the department and what the punch means.
 */
export async function clockAction(
  orgSlug: string,
  _previous: ClockState,
  data: FormData
): Promise<ClockState> {
  const session = await requireSession(`/${orgSlug}/me/clock`);
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return { status: "error", message: NO_ACCESS };
  }
  const code = data.get("code");
  const key = data.get("idempotency_key");
  // Every answer carries the key to use next, so the form never falls back to a spent one.
  const carried = typeof key === "string" ? key : undefined;
  const token = typeof code === "string" ? code.trim() : "";
  if (token.length < 8 || token.length > 200) {
    return {
      status: "error",
      message: "Enter the clock point code.",
      nextKey: carried,
    };
  }
  if (typeof key !== "string" || !KEY_RE.test(key)) {
    return { status: "error", message: TRY_AGAIN, nextKey: newKey() };
  }
  const outcome = await clockAtSite(session.accessToken, token, key);
  if (outcome.ok) {
    revalidatePath(`/${orgSlug}/me/timesheets`);
    return {
      status: "done",
      message: "",
      nextKey: newKey(),
      result: outcome.result,
    };
  }
  if (outcome.reason === "refused") {
    // A fresh key after every answer, so a refused key reuse can be retried.
    return {
      status: "error",
      message: outcome.message,
      nextKey: newKey(),
    };
  }
  // Unknown outcome: the same key is kept so a retry cannot punch twice.
  return { status: "error", message: TRY_AGAIN, nextKey: key };
}
