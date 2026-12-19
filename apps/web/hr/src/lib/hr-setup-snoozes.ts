import "server-only";
import type { NotificationSnoozePublic } from "@barrelsgd/api-client";
import {
  notificationSnoozeCreateSchema,
  notificationsCreateNotificationSnoozeStatus201Schema,
  notificationsGetNotificationSnoozesStatus200Schema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch, authApiFetchResponse } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { runWrite } from "@/lib/hr-setup-write";
import { reportError } from "@/lib/report-error";

export type SnoozesLoad =
  | { ok: true; snoozes: NotificationSnoozePublic[] }
  /** The API refused (needs `notifications.manage`). Expected, not reported. */
  | { ok: false; reason: "not-admin" }
  | { ok: false; reason: "not-found" }
  | { ok: false; reason: "unavailable" };

/** The organisation's active snoozes (`GET /notifications/snoozes`). */
export async function loadNotificationSnoozes(
  accessToken: string,
  organisationId: string
): Promise<SnoozesLoad> {
  try {
    const snoozes = await authApiFetch(
      getAuthConfig(),
      `/notifications/snoozes?${new URLSearchParams({ organisation_id: organisationId })}`,
      {
        parse: (payload: unknown) =>
          notificationsGetNotificationSnoozesStatus200Schema.parse(payload),
      },
      { accessToken }
    );
    return { ok: true, snoozes };
  } catch (error) {
    if (isAuthApiError(error)) {
      if (error.status === 403) {
        return { ok: false, reason: "not-admin" };
      }
      if (error.status === 404) {
        return { ok: false, reason: "not-found" };
      }
    }
    reportError(error, "hr-setup-snoozes");
    return { ok: false, reason: "unavailable" };
  }
}

export interface SnoozeFields {
  entityId: string | null;
  entityType: string | null;
  eventKey: string;
  reason: string;
  until: Date;
}

/** Snooze one notification (`POST /notifications/snoozes`). */
export function createNotificationSnooze(
  accessToken: string,
  organisationId: string,
  fields: SnoozeFields
): Promise<WriteOutcome<NotificationSnoozePublic>> {
  const parsed = notificationSnoozeCreateSchema.safeParse({
    event_key: fields.eventKey,
    until: fields.until.toISOString(),
    reason: fields.reason,
    entity_type: fields.entityType,
    entity_id: fields.entityId,
  });
  if (!parsed.success) {
    return Promise.resolve({ ok: false, reason: "invalid" });
  }
  const query = new URLSearchParams({ organisation_id: organisationId });
  return runWrite("hr-setup-snooze-create", () =>
    authApiFetch(
      getAuthConfig(),
      `/notifications/snoozes?${query}`,
      {
        parse: (payload: unknown) =>
          notificationsCreateNotificationSnoozeStatus201Schema.parse(payload),
      },
      { accessToken, method: "POST", body: parsed.data }
    )
  );
}

/** End a snooze early (`DELETE /notifications/snoozes/{id}`, answers 204). */
export function endNotificationSnooze(
  accessToken: string,
  organisationId: string,
  snoozeId: string
): Promise<WriteOutcome<true>> {
  const query = new URLSearchParams({ organisation_id: organisationId });
  return runWrite("hr-setup-snooze-end", async () => {
    await authApiFetchResponse(
      getAuthConfig(),
      `/notifications/snoozes/${encodeURIComponent(snoozeId)}?${query}`,
      { accessToken, method: "DELETE" }
    );
    return true as const;
  });
}
