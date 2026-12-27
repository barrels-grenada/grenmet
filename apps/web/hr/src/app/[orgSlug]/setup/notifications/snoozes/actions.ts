"use server";

import { revalidatePath } from "next/cache";
import { loadNotificationSettings } from "@/lib/hr-setup-notifications";
import {
  createNotificationSnooze,
  endNotificationSnooze,
  loadNotificationSnoozes,
} from "@/lib/hr-setup-snoozes";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requirePageSession } from "@/lib/page-session";
import type { SetupFormState } from "@/lib/setup-form-state";
import {
  SNOOZE_ENTITY_ID_MAX,
  SNOOZE_ENTITY_TYPE_MAX,
  SNOOZE_REASON_MAX,
  snoozeEnd,
} from "@/lib/snooze-durations";

const NO_ACCESS = "You cannot change notifications in this organisation.";
const UNAVAILABLE = "We could not check this just now. Try again.";
const NOT_FOUND = "This notification is not in this organisation.";
const URGENT = "This notification is urgent and cannot be snoozed.";
const SNOOZE_NOT_FOUND = "This snooze is not in this organisation.";
const SNOOZE_FAILED = "We could not snooze this notification. Try again.";
const END_FAILED = "We could not end this snooze. Try again.";
const BAD_DURATION = "Choose how long to snooze it.";
const BAD_ITEM =
  "Give both the item type and the item id, or leave both empty.";
const TOO_LONG = "One of the answers is too long.";

function error(message: string): SetupFormState {
  return { status: "error", message };
}

function text(data: FormData, key: string): string {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Snooze one notification. The slug is re-checked and the event key must be
 * one of this organisation's own events, read from the API now. The end time
 * is worked out here from a fixed list of lengths, never taken from the form.
 * The API checks `notifications.manage`.
 */
export async function createSnoozeAction(
  orgSlug: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/setup/notifications/snoozes`,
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
  const until = snoozeEnd(text(data, "hours"), new Date());
  if (!until) {
    return error(BAD_DURATION);
  }
  const reason = text(data, "reason");
  const entityType = text(data, "entity_type");
  const entityId = text(data, "entity_id");
  if (Boolean(entityType) !== Boolean(entityId)) {
    return error(BAD_ITEM);
  }
  if (
    reason.length > SNOOZE_REASON_MAX ||
    entityType.length > SNOOZE_ENTITY_TYPE_MAX ||
    entityId.length > SNOOZE_ENTITY_ID_MAX
  ) {
    return error(TOO_LONG);
  }
  const load = await loadNotificationSettings(
    session.accessToken,
    organisationId
  );
  if (!load.ok) {
    return error(load.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS);
  }
  const eventKey = text(data, "event_key");
  const event = load.settings.find((item) => item.event_key === eventKey);
  if (!event) {
    return error(NOT_FOUND);
  }
  if (!event.snoozable) {
    return error(URGENT);
  }
  const outcome = await createNotificationSnooze(
    session.accessToken,
    organisationId,
    {
      eventKey: event.event_key,
      until,
      reason,
      entityType: entityType || null,
      entityId: entityId || null,
    }
  );
  if (!outcome.ok) {
    return error(SNOOZE_FAILED);
  }
  revalidatePath(`/${orgSlug}/setup/notifications/snoozes`);
  return { status: "done", message: `${event.label} snoozed.` };
}

/**
 * End a snooze early. The slug is re-checked and the id must be one of this
 * organisation's own active snoozes, read from the API now.
 */
export async function endSnoozeAction(
  orgSlug: string,
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/setup/notifications/snoozes`,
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
  const load = await loadNotificationSnoozes(
    session.accessToken,
    organisationId
  );
  if (!load.ok) {
    return error(load.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS);
  }
  const snooze = load.snoozes.find((item) => item.id === text(data, "id"));
  if (!snooze) {
    return error(SNOOZE_NOT_FOUND);
  }
  const outcome = await endNotificationSnooze(
    session.accessToken,
    organisationId,
    snooze.id
  );
  if (!outcome.ok) {
    return error(END_FAILED);
  }
  revalidatePath(`/${orgSlug}/setup/notifications/snoozes`);
  return { status: "done", message: "Snooze ended." };
}
