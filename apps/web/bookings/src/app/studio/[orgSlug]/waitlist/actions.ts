"use server";

// Waitlist: staff remove one entry (#2054). Owners and admins only; the action
// re-checks the session and derives the organisation from the person's own list
// by slug. FastAPI checks the role again and answers 404 for another business.

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";
import type { ActionState } from "@/lib/studio-action-state";
import { findOrganisation, removeWaitlistEntry } from "@/lib/studio-api";
import type { StudioFailure } from "@/lib/studio-errors";
import { ADMIN_REQUIRED, actionFailure } from "@/lib/studio-errors";
import { canManageBookings, isUuid } from "@/lib/studio-view";

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/u;

function fail(failure: StudioFailure): ActionState {
  return { status: "error", ...failure };
}

/** Takes one entry off the waitlist. The customer is not emailed. */
export async function removeWaitlistEntryAction(
  orgSlug: string,
  entryId: string
): Promise<ActionState> {
  const here = `/studio/${orgSlug}/waitlist`;
  if (!(SLUG.test(orgSlug) && isUuid(entryId))) {
    return fail({
      kind: "not_found",
      message: "We could not find that waitlist entry.",
      nextStep: "Reload the waitlist and choose again.",
    });
  }
  const session = await getSession();
  if (!session) {
    redirect(`/signin?${new URLSearchParams({ returnTo: here })}`);
  }
  try {
    const org = await findOrganisation(session.accessToken, orgSlug);
    if (!org) {
      return fail({
        kind: "not_found",
        message: "We could not find that business.",
        nextStep: "Go back to your businesses and choose again.",
      });
    }
    if (!canManageBookings(org.role)) {
      return fail(ADMIN_REQUIRED);
    }
    await removeWaitlistEntry(session.accessToken, org.id, entryId);
  } catch (error) {
    const failure = actionFailure(error);
    if (failure.kind === "signed_out") {
      redirect(`/signin?${new URLSearchParams({ returnTo: here })}`);
    }
    reportError(error, "studio");
    return fail(failure);
  }
  revalidatePath(here);
  return {
    status: "success",
    message: "Removed from the waitlist. They were not emailed.",
  };
}
