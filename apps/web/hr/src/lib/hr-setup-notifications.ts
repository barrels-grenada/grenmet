import "server-only";
import type {
  NotificationParams,
  NotificationSettingPublic,
} from "@barrelsgd/api-client";
import {
  notificationSettingUpdateSchema,
  notificationsGetNotificationSettingsStatus200Schema,
  notificationsUpdateNotificationSettingStatus200Schema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { runWrite } from "@/lib/hr-setup-write";
import { reportError } from "@/lib/report-error";

export type NotificationsLoad =
  | { ok: true; settings: NotificationSettingPublic[] }
  /** The API refused (needs `notifications.manage`). Expected, not reported. */
  | { ok: false; reason: "not-admin" }
  /** Not an organisation the API will show this person. Expected, not reported. */
  | { ok: false; reason: "not-found" }
  | { ok: false; reason: "unavailable" };

/** The organisation's notification settings (`GET /notifications/settings`). */
export async function loadNotificationSettings(
  accessToken: string,
  organisationId: string
): Promise<NotificationsLoad> {
  try {
    const result = await authApiFetch(
      getAuthConfig(),
      `/notifications/settings?${new URLSearchParams({ organisation_id: organisationId })}`,
      {
        parse: (payload: unknown) =>
          notificationsGetNotificationSettingsStatus200Schema.parse(payload),
      },
      { accessToken }
    );
    return { ok: true, settings: result.events };
  } catch (error) {
    if (isAuthApiError(error)) {
      if (error.status === 403) {
        return { ok: false, reason: "not-admin" };
      }
      if (error.status === 404) {
        return { ok: false, reason: "not-found" };
      }
    }
    reportError(error, "hr-setup-notifications");
    return { ok: false, reason: "unavailable" };
  }
}

export interface NotificationFields {
  body: string | null;
  /** Null keeps the current choice (the event's email cannot be switched). */
  emailEnabled: boolean | null;
  enabled: boolean;
  params: NotificationParams;
  recipientRoles: string[];
  title: string | null;
}

/** Change one event's setting (`PUT /notifications/settings/{event_key}`). */
export function saveNotificationSetting(
  accessToken: string,
  organisationId: string,
  eventKey: string,
  fields: Omit<NotificationFields, "emailEnabled"> & { emailEnabled: boolean }
): Promise<WriteOutcome<NotificationSettingPublic>> {
  const parsed = notificationSettingUpdateSchema.safeParse({
    enabled: fields.enabled,
    email_enabled: fields.emailEnabled,
    recipient_roles: fields.recipientRoles,
    title_template: fields.title,
    body_template: fields.body,
    params: fields.params,
  });
  if (!parsed.success) {
    return Promise.resolve({ ok: false, reason: "invalid" });
  }
  const body = parsed.data;
  const query = new URLSearchParams({ organisation_id: organisationId });
  return runWrite("hr-setup-notification-save", () =>
    authApiFetch(
      getAuthConfig(),
      `/notifications/settings/${encodeURIComponent(eventKey)}?${query}`,
      {
        parse: (payload: unknown) =>
          notificationsUpdateNotificationSettingStatus200Schema.parse(payload),
      },
      { accessToken, method: "PUT", body }
    )
  );
}
