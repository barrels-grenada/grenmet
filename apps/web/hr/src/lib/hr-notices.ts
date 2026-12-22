import "server-only";
import type { NoticeCreate, NoticeTargetsPublic } from "@barrelsgd/api-client";
import {
  notificationsListNotificationNoticeOptionsStatus200Schema,
  notificationsSendNotificationNoticeStatus201Schema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

export type NoticeTargetsLoad =
  | { ok: true; targets: NoticeTargetsPublic }
  /** The API refused: no `notifications.notice.send` here. Expected, not reported. */
  | { ok: false; reason: "not-allowed" }
  | { ok: false; reason: "unavailable" };

function organisationQuery(organisationId: string): string {
  return new URLSearchParams({ organisation_id: organisationId }).toString();
}

/** Who this person may send to (`GET /notifications/notices/options`). */
export async function loadNoticeTargets(
  accessToken: string,
  organisationId: string
): Promise<NoticeTargetsLoad> {
  try {
    const targets = await authApiFetch(
      getAuthConfig(),
      `/notifications/notices/options?${organisationQuery(organisationId)}`,
      {
        parse: (payload: unknown) =>
          notificationsListNotificationNoticeOptionsStatus200Schema.parse(
            payload
          ),
      },
      { accessToken }
    );
    return { ok: true, targets };
  } catch (error) {
    if (
      isAuthApiError(error) &&
      (error.status === 403 || error.status === 404)
    ) {
      return { ok: false, reason: "not-allowed" };
    }
    if (!(isAuthApiError(error) && error.status === 429)) {
      reportError(error, "hr-notice-options");
    }
    return { ok: false, reason: "unavailable" };
  }
}

export type NoticeSendOutcome =
  | { ok: true; recipients: number }
  /** The hourly limit; `retryAfter` is in seconds when the API said. */
  | { ok: false; reason: "limit"; retryAfter: number | undefined }
  /** A reason the person can act on. Nothing was sent. */
  | { ok: false; reason: "refused"; message: string }
  /** No clear answer: the notice may or may not have gone. */
  | { ok: false; reason: "unavailable" };

/** The wait the API puts in a 429 body; the body is untrusted. */
function retryAfterSeconds(body: unknown): number | undefined {
  const wait = (body as { retry_after?: unknown } | null | undefined)
    ?.retry_after;
  return typeof wait === "number" && wait > 0 ? wait : undefined;
}

/** Send one notice (`POST /notifications/notices`). */
export async function sendNotice(
  accessToken: string,
  organisationId: string,
  notice: NoticeCreate
): Promise<NoticeSendOutcome> {
  try {
    const sent = await authApiFetch(
      getAuthConfig(),
      `/notifications/notices?${organisationQuery(organisationId)}`,
      {
        parse: (payload: unknown) =>
          notificationsSendNotificationNoticeStatus201Schema.parse(payload),
      },
      { accessToken, method: "POST", body: notice }
    );
    return { ok: true, recipients: sent.recipients };
  } catch (error) {
    if (isAuthApiError(error)) {
      if (error.status === 429) {
        return {
          ok: false,
          reason: "limit",
          retryAfter: retryAfterSeconds(error.body),
        };
      }
      if ([400, 403, 404, 422].includes(error.status)) {
        return { ok: false, reason: "refused", message: error.detail };
      }
    }
    reportError(error, "hr-notice-send");
    return { ok: false, reason: "unavailable" };
  }
}
