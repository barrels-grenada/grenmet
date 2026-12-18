"use server";

// Settings > Waitlist: the per-business switch for the waitlist of a fully
// booked day (#2054). Owners and admins only; the action re-checks the session
// and derives the organisation from the person's own list by slug. FastAPI
// checks the role again.

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";
import type { ActionState } from "@/lib/studio-action-state";
import { findOrganisation, setWaitlistEnabled } from "@/lib/studio-api";
import type { StudioFailure } from "@/lib/studio-errors";
import { ADMIN_REQUIRED, actionFailure } from "@/lib/studio-errors";
import { canManageBookings } from "@/lib/studio-view";

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/u;

function fail(failure: StudioFailure): ActionState {
  return { status: "error", ...failure };
}

/** Switches the waitlist on or off; the checkbox's "on" is the only yes. */
export async function setWaitlistAction(
  orgSlug: string,
  _previous: ActionState,
  formData: FormData
): Promise<ActionState> {
  const here = `/studio/${orgSlug}/settings`;
  if (!SLUG.test(orgSlug)) {
    return fail({
      kind: "not_found",
      message: "We could not find that business.",
      nextStep: "Go back to your businesses and choose again.",
    });
  }
  const session = await getSession();
  if (!session) {
    redirect(`/signin?${new URLSearchParams({ returnTo: here })}`);
  }
  const enabled = formData.get("enabled") === "on";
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
    await setWaitlistEnabled(session.accessToken, org.id, enabled);
  } catch (error) {
    const failure = actionFailure(error);
    if (failure.kind === "signed_out") {
      redirect(`/signin?${new URLSearchParams({ returnTo: here })}`);
    }
    reportError(error, "studio");
    return fail(failure);
  }
  revalidatePath(here);
  revalidatePath(`/studio/${orgSlug}/waitlist`);
  return {
    status: "success",
    message: enabled
      ? "The waitlist is on. Customers can join it for a fully booked day."
      : "The waitlist is off. New joins and new emails stop. People already on it resume if you switch it back on before their day ends.",
  };
}
