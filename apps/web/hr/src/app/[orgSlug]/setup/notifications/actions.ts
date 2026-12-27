"use server";

import type { NotificationParams } from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import {
  loadNotificationSettings,
  saveNotificationSetting,
} from "@/lib/hr-setup-notifications";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requirePageSession } from "@/lib/page-session";
import { parseNotificationForm } from "@/lib/setup-form-parse";
import type { SetupFormState } from "@/lib/setup-form-state";

const NO_ACCESS = "You cannot change notifications in this organisation.";
const UNAVAILABLE = "We could not check this just now. Try again.";

function error(message: string): SetupFormState {
  return { status: "error", message };
}

const PARAM_KEYS = [
  "remind_after_days",
  "escalate_after_days",
  "expiry_days_before",
] as const;

/**
 * Change one notification's setting. The slug is re-checked, and the event
 * key must be one of this organisation's own events, read from the API now;
 * the timing settings the form may carry are the ones that event already has,
 * never ones the form invents. The API checks `notifications.manage`.
 */
export async function saveNotificationAction(
  orgSlug: string,
  eventKey: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/setup/notifications`,
    data
  );
  if (refusal) {
    return { status: "error", message: refusal };
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return error(NO_ACCESS);
  }
  const organisationId = access.organisation.id;
  const load = await loadNotificationSettings(
    session.accessToken,
    organisationId
  );
  if (!load.ok) {
    return error(load.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS);
  }
  const current = load.settings.find((item) => item.event_key === eventKey);
  if (!current) {
    return error("This notification is not in this organisation.");
  }
  const keys = PARAM_KEYS.filter((key: keyof NotificationParams) => {
    const value = current.params[key];
    return value !== null && value !== undefined;
  });
  const parsed = parseNotificationForm(data, keys, current.email_mutable);
  if (!parsed.ok) {
    return error(parsed.message);
  }
  const outcome = await saveNotificationSetting(
    session.accessToken,
    organisationId,
    current.event_key,
    {
      ...parsed.value,
      emailEnabled: parsed.value.emailEnabled ?? current.email_enabled,
      recipientRoles: data.has("roles")
        ? parsed.value.recipientRoles
        : current.recipient_roles,
    }
  );
  if (!outcome.ok) {
    return error(writeFailureMessage(outcome, "notification"));
  }
  revalidatePath(`/${orgSlug}/setup/notifications`);
  return { status: "done", message: `${outcome.value.label} saved.` };
}
