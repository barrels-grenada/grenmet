import "server-only";
import type {
  CapDisseminationCreate,
  CapFeedImportCreate,
  CapFeedImportUpdate,
  CapPostEventReviewCreate,
  CapPredefinedAreaCreate,
  CapSettingsUpdate,
  CapWebhookCreate,
  CapWebhookUpdate,
} from "@barrelsgd/api-client";
import {
  capAlertPublicSchema,
  capDeliveryChannelPublicSchema,
  capDisseminationEntryPublicSchema,
  capFeedImportPublicSchema,
  capPostEventReviewPublicSchema,
  capPredefinedAreaPublicSchema,
  capSettingsPublicSchema,
  capWebhookCreatedSchema,
  capWebhookPublicSchema,
} from "@barrelsgd/api-client";
import { authApiFetch, authApiFetchResponse } from "@barrelsgd/auth/server";
import { getAuthConfig } from "./auth-config";

/**
 * FastAPI writes for the desk's admin screens, called only from server actions
 * (`runDeskAction`). Browser code never builds these URLs, so the desk proxy's
 * allow-list does not grow for them. Paths use constant templates and
 * validated ids only.
 */
export function patchCapSettings(accessToken: string, body: CapSettingsUpdate) {
  return authApiFetch(
    getAuthConfig(),
    "/cap/settings",
    capSettingsPublicSchema,
    {
      accessToken,
      body,
      cache: "no-store",
      method: "PATCH",
    }
  );
}

export function createCapFeed(accessToken: string, body: CapFeedImportCreate) {
  return authApiFetch(
    getAuthConfig(),
    "/cap/feeds",
    capFeedImportPublicSchema,
    {
      accessToken,
      body,
      cache: "no-store",
      method: "POST",
    }
  );
}

export function updateCapFeed(
  accessToken: string,
  feedId: string,
  body: CapFeedImportUpdate
) {
  return authApiFetch(
    getAuthConfig(),
    `/cap/feeds/${encodeURIComponent(feedId)}`,
    capFeedImportPublicSchema,
    { accessToken, body, cache: "no-store", method: "PATCH" }
  );
}

/** FastAPI answers 204 with no body, so only the status is checked. */
export async function deleteCapFeed(accessToken: string, feedId: string) {
  await authApiFetchResponse(
    getAuthConfig(),
    `/cap/feeds/${encodeURIComponent(feedId)}`,
    { accessToken, cache: "no-store", method: "DELETE" }
  );
}

/** Returns the signing secret once. Only the create response carries it. */
export function createCapWebhook(accessToken: string, body: CapWebhookCreate) {
  return authApiFetch(
    getAuthConfig(),
    "/cap/webhooks",
    capWebhookCreatedSchema,
    { accessToken, body, cache: "no-store", method: "POST" }
  );
}

/** Rename, retarget or disable (status INACTIVE). Never returns the secret. */
export function updateCapWebhook(
  accessToken: string,
  webhookId: string,
  body: CapWebhookUpdate
) {
  return authApiFetch(
    getAuthConfig(),
    `/cap/webhooks/${encodeURIComponent(webhookId)}`,
    capWebhookPublicSchema,
    { accessToken, body, cache: "no-store", method: "PATCH" }
  );
}

/** A saved area is reusable in every later alert. Needs cap.areas.manage. */
export function createPredefinedArea(
  accessToken: string,
  body: CapPredefinedAreaCreate
) {
  return authApiFetch(
    getAuthConfig(),
    "/cap/areas/predefined",
    capPredefinedAreaPublicSchema,
    { accessToken, body, cache: "no-store", method: "POST" }
  );
}

/**
 * A new Draft copied from one alert. It is not an Update of the original: the
 * copy has its own identifier and cannot replace the warning it came from.
 */
export function duplicateCapAlert(accessToken: string, alertId: string) {
  return authApiFetch(
    getAuthConfig(),
    `/cap/alerts/${encodeURIComponent(alertId)}/duplicate`,
    capAlertPublicSchema,
    { accessToken, cache: "no-store", method: "POST" }
  );
}

/** Retry one failed delivery channel of an alert. `channel` is checked by the caller. */
export function retryCapDelivery(
  accessToken: string,
  alertId: string,
  channel: string
) {
  return authApiFetch(
    getAuthConfig(),
    `/cap/alerts/${alertId}/delivery/${channel}/retry`,
    capDeliveryChannelPublicSchema,
    { accessToken, cache: "no-store", method: "POST" }
  );
}

/** Records one hand-made contact (a call, radio message or other) on a published alert. Never a delivery claim. */
export function recordCapDissemination(
  accessToken: string,
  alertId: string,
  body: CapDisseminationCreate
) {
  return authApiFetch(
    getAuthConfig(),
    `/cap/alerts/${encodeURIComponent(alertId)}/dissemination`,
    capDisseminationEntryPublicSchema,
    { accessToken, body, cache: "no-store", method: "POST" }
  );
}

/** Adds one review note to a closed (expired or cancelled) warning. The note cannot be changed or removed. */
export function recordCapPostEventReview(
  accessToken: string,
  alertId: string,
  body: CapPostEventReviewCreate
) {
  return authApiFetch(
    getAuthConfig(),
    `/cap/alerts/${encodeURIComponent(alertId)}/post-event-reviews`,
    capPostEventReviewPublicSchema,
    { accessToken, body, cache: "no-store", method: "POST" }
  );
}
