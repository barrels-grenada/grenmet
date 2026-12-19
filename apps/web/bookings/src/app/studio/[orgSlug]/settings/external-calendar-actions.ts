"use server";

// Server actions for a provider's external calendar (Settings > People, #1977).
// Owners and admins connect, switch, refresh and remove; the API checks the same
// role on every call. The address the person pastes is a secret: it is read from
// the form, sent once to FastAPI, and never logged, reported or returned to the
// page. Failures come back as ExternalCalendarState; only a session that has
// ended redirects, and only a server fault is reported.

import { ResponseError } from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type {
  ExternalCalendarAction,
  ExternalCalendarState,
} from "@/lib/external-calendar";
import { calendarFailure, feedErrorMessage } from "@/lib/external-calendar";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";
import {
  createExternalCalendar,
  deleteExternalCalendar,
  findOrganisation,
  refreshExternalCalendar,
  updateExternalCalendar,
} from "@/lib/studio-api";
import type { StudioFailure } from "@/lib/studio-errors";
import { canManageBookings, isUuid } from "@/lib/studio-view";

/** Matches the API's limit on the address (`ExternalCalendarFeedCreate`). */
const URL_MAX_CHARS = 2048;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/u;

const ADMIN_REQUIRED: StudioFailure = {
  kind: "forbidden",
  message: "You need admin access to change calendars.",
  nextStep: "Ask the business owner to make you an admin, then try again.",
};

const NOT_FOUND: StudioFailure = {
  kind: "not_found",
  message: "We could not find that business.",
  nextStep: "Go back to Studio and choose the business again.",
};

const BAD_PROVIDER: StudioFailure = {
  kind: "invalid",
  message: "Choose a provider and try again.",
  nextStep: "Reload the page and connect the calendar again.",
};

const BAD_FEED: StudioFailure = {
  kind: "not_found",
  message: "That calendar is no longer connected.",
  nextStep: "Reload the page to see the calendars that are connected.",
};

type Authorised =
  | { ok: true; accessToken: string; organisationId: string }
  | { ok: false; state: ExternalCalendarState };

/** Session, then the organisation from the person's own list, then the role. */
async function authorise(orgSlug: string): Promise<Authorised> {
  if (!SLUG.test(orgSlug)) {
    return { ok: false, state: { status: "error", ...NOT_FOUND } };
  }
  const session = await getSession();
  if (!session) {
    redirect(
      `/signin?${new URLSearchParams({ returnTo: `/studio/${orgSlug}/settings` })}`
    );
  }
  try {
    const org = await findOrganisation(session.accessToken, orgSlug);
    if (!org) {
      return { ok: false, state: { status: "error", ...NOT_FOUND } };
    }
    if (!canManageBookings(org.role)) {
      return { ok: false, state: { status: "error", ...ADMIN_REQUIRED } };
    }
    return {
      ok: true,
      accessToken: session.accessToken,
      organisationId: org.id,
    };
  } catch (error) {
    return { ok: false, state: refusal(orgSlug, error, "change") };
  }
}

/**
 * Turns a thrown API error into form state. A 401 goes to sign-in. A server
 * fault is reported as a fresh error that names only the status, so neither the
 * request nor the response body (which could echo a pasted address) is sent on.
 * A non-API error is rethrown by `calendarFailure`.
 */
function refusal(
  orgSlug: string,
  error: unknown,
  action: ExternalCalendarAction
): ExternalCalendarState {
  const failure = calendarFailure(error, action);
  if (failure.kind === "signed_out") {
    redirect(
      `/signin?${new URLSearchParams({ returnTo: `/studio/${orgSlug}/settings` })}`
    );
  }
  if (ResponseError.is(error) && error.status >= 500) {
    // A new error with only the status: the response body is never reported.
    reportError(
      new Error(`External calendar request failed with status ${error.status}`),
      "studio"
    );
  }
  return { status: "error", ...failure };
}

function saved(orgSlug: string, message: string): ExternalCalendarState {
  revalidatePath(`/studio/${orgSlug}/settings`);
  revalidatePath(`/studio/${orgSlug}/people`);
  return { status: "success", message };
}

/**
 * Connects the provider's calendar. The address is read from the form, checked
 * for presence and length here, and sent once; the server decides whether it is
 * https and readable. The form is cleared by the browser after the submit, so
 * the address never comes back on the page.
 */
export async function connectExternalCalendarAction(
  orgSlug: string,
  providerId: string,
  _previous: ExternalCalendarState,
  formData: FormData
): Promise<ExternalCalendarState> {
  const auth = await authorise(orgSlug);
  if (!auth.ok) {
    return auth.state;
  }
  if (!isUuid(providerId)) {
    return { status: "error", ...BAD_PROVIDER };
  }
  const typed = formData.get("url");
  const url = typeof typed === "string" ? typed.trim() : "";
  if (url.length === 0) {
    return {
      status: "error",
      kind: "invalid",
      message: "Paste the calendar link first.",
      nextStep: "Copy the calendar (ICS) link from your booking tool.",
    };
  }
  if (url.length > URL_MAX_CHARS) {
    return {
      status: "error",
      kind: "invalid",
      message: "That address is too long to be a calendar link.",
      nextStep: "Copy the calendar (ICS) link again.",
    };
  }
  try {
    await createExternalCalendar(auth.accessToken, auth.organisationId, {
      provider_id: providerId,
      url,
    });
  } catch (error) {
    return refusal(orgSlug, error, "connect");
  }
  return saved(
    orgSlug,
    "Calendar connected. Its busy times will be read within about 15 minutes, or use Refresh now."
  );
}

/** Turns a feed on or off. A disabled feed blocks nothing. */
export async function setExternalCalendarEnabledAction(
  orgSlug: string,
  feedId: string,
  enabled: boolean,
  _previous: ExternalCalendarState,
  _formData: FormData
): Promise<ExternalCalendarState> {
  const auth = await authorise(orgSlug);
  if (!auth.ok) {
    return auth.state;
  }
  if (!isUuid(feedId)) {
    return { status: "error", ...BAD_FEED };
  }
  try {
    await updateExternalCalendar(
      auth.accessToken,
      auth.organisationId,
      feedId,
      {
        enabled,
      }
    );
  } catch (error) {
    return refusal(orgSlug, error, "change");
  }
  return saved(
    orgSlug,
    enabled ? "Calendar turned on." : "Calendar turned off."
  );
}

/** Reads the calendar now. The API answers 409 within a minute of the last read. */
export async function refreshExternalCalendarAction(
  orgSlug: string,
  feedId: string,
  _previous: ExternalCalendarState,
  _formData: FormData
): Promise<ExternalCalendarState> {
  const auth = await authorise(orgSlug);
  if (!auth.ok) {
    return auth.state;
  }
  if (!isUuid(feedId)) {
    return { status: "error", ...BAD_FEED };
  }
  let feed: Awaited<ReturnType<typeof refreshExternalCalendar>>;
  try {
    feed = await refreshExternalCalendar(
      auth.accessToken,
      auth.organisationId,
      feedId
    );
  } catch (error) {
    return refusal(orgSlug, error, "refresh");
  }
  // The API answers 200 even when the read failed; the feed says why.
  const errorText = feedErrorMessage(feed.last_error);
  if (errorText) {
    revalidatePath(`/studio/${orgSlug}/settings`);
    revalidatePath(`/studio/${orgSlug}/people`);
    return {
      status: "error",
      kind: "unavailable",
      message: errorText,
      nextStep: "Use Refresh now to try again, or connect the link again.",
    };
  }
  return saved(orgSlug, "Calendar read just now.");
}

/** Removes the calendar. The client asks first in a dialog. */
export async function removeExternalCalendarAction(
  orgSlug: string,
  feedId: string,
  _previous: ExternalCalendarState,
  _formData: FormData
): Promise<ExternalCalendarState> {
  const auth = await authorise(orgSlug);
  if (!auth.ok) {
    return auth.state;
  }
  if (!isUuid(feedId)) {
    return { status: "error", ...BAD_FEED };
  }
  try {
    await deleteExternalCalendar(auth.accessToken, auth.organisationId, feedId);
  } catch (error) {
    return refusal(orgSlug, error, "remove");
  }
  return saved(
    orgSlug,
    "Calendar removed. Its busy times no longer block bookings."
  );
}
