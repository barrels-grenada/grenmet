import "server-only";

import {
  incidentCategoryListSchema,
  incidentDetailSchema,
  incidentPageSchema,
  incidentTimelinePublicSchema,
  myMembershipPublicSchema,
  opsLogCategoryFollowSchema,
  opsLogCategoryListSchema,
  opsLogCommentPublicSchema,
  opsLogEntryDetailSchema,
  opsLogEntryPageSchema,
  opsLogEntryPublicSchema,
  opsLogHandoverListSchema,
  opsLogHandoverPublicSchema,
  opsLogListSchema,
  opsLogSummarySubscriptionSchema,
  opsPictureSchema,
} from "@barrelsgd/api-client";
import { z } from "zod";
import { getAuthConfig } from "@/lib/auth-config";

const TIMEOUT_MS = 10_000;

export class OpsApiError extends Error {
  readonly status: number;

  /** The API's own words for a refusal, when it sent a sentence. */
  readonly detail?: string;

  constructor(status: number, detail?: string) {
    super(`Request failed (${status})`);
    this.name = "OpsApiError";
    this.status = status;
    this.detail = detail;
  }
}

// The API's ids are a short prefix and hex (`inc_` + 16 hex, `ole_`, `olg_`), not UUIDs,
// so the guard allows word characters and dashes only: no dot, slash, percent or space.
const ID_SHAPE = /^[A-Za-z0-9_-]{1,100}$/u;

/**
 * An id from the address goes into an API path, so anything that has not the
 * shape of an id (for example `..`) is refused here as a 404 and never proxied.
 */
function safeId(id: string): string {
  if (!ID_SHAPE.test(id)) throw new OpsApiError(404);
  return encodeURIComponent(id);
}

async function detailOf(response: Response): Promise<string | undefined> {
  const body = (await response.json().catch(() => null)) as {
    detail?: unknown;
  } | null;
  return typeof body?.detail === "string"
    ? body.detail.slice(0, 300)
    : undefined;
}

/**
 * Server-side GET with the person's token. The shared `authApiFetch` cannot add
 * the `X-Barrels-Organisation` header the picture route needs, so this is the
 * one place that does.
 */
async function request<T>(
  method: "GET" | "POST" | "PUT",
  path: string,
  parser: { parse: (payload: unknown) => T },
  accessToken: string,
  organisationId?: string,
  body?: unknown
): Promise<T> {
  const config = getAuthConfig();
  const headers = new Headers({
    accept: "application/json",
    authorization: `Bearer ${accessToken}`,
  });
  if (organisationId) headers.set("x-barrels-organisation", organisationId);
  if (body !== undefined) headers.set("content-type", "application/json");
  const response = await fetch(
    `${config.authApiBaseUrl}${config.authApiPrefix}${path}`,
    {
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      headers,
      method,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }
  );
  if (!response.ok) {
    throw new OpsApiError(response.status, await detailOf(response));
  }
  return parser.parse(await response.json());
}

function get<T>(
  path: string,
  parser: { parse: (payload: unknown) => T },
  accessToken: string,
  organisationId?: string
) {
  return request("GET", path, parser, accessToken, organisationId);
}

/** The person's active organisation memberships (`GET /organisations/mine`). */
export function listMyMemberships(accessToken: string) {
  return get(
    "/organisations/mine",
    z.array(myMembershipPublicSchema),
    accessToken
  );
}

/** The organisation's operations picture (`GET /opspicture/org/picture`). */
export function getPicture(accessToken: string, organisationId: string) {
  return get(
    "/opspicture/org/picture",
    opsPictureSchema,
    accessToken,
    organisationId
  );
}

/** The organisation's ops logs (`GET /opslog/org/logs`); archived ones are hidden by the caller. */
export async function listLogs(
  accessToken: string,
  organisationId: string,
  includeArchived = false
) {
  const query = includeArchived ? "?include_archived=true" : "";
  return (
    await get(
      `/opslog/org/logs${query}`,
      opsLogListSchema,
      accessToken,
      organisationId
    )
  ).data;
}

export function getSummarySubscription(
  accessToken: string,
  organisationId: string,
  logId: string
) {
  return get(
    `/opslog/org/logs/${safeId(logId)}/summary-subscription`,
    opsLogSummarySubscriptionSchema,
    accessToken,
    organisationId
  );
}

export function setSummarySubscription(
  accessToken: string,
  organisationId: string,
  logId: string,
  subscribed: boolean
) {
  return request(
    "PUT",
    `/opslog/org/logs/${safeId(logId)}/summary-subscription`,
    opsLogSummarySubscriptionSchema,
    accessToken,
    organisationId,
    { subscribed }
  );
}

export function listLogCategories(
  accessToken: string,
  organisationId: string,
  logId: string
) {
  return get(
    `/opslog/org/logs/${safeId(logId)}/categories`,
    opsLogCategoryListSchema,
    accessToken,
    organisationId
  );
}

export function setCategoryFollow(
  accessToken: string,
  organisationId: string,
  categoryId: string,
  following: boolean
) {
  return request(
    "PUT",
    `/opslog/org/categories/${safeId(categoryId)}/follow`,
    opsLogCategoryFollowSchema,
    accessToken,
    organisationId,
    { following }
  );
}

/** Write an entry (`POST /opslog/org/logs/{id}/entries`). */
export function createLogEntry(
  accessToken: string,
  organisationId: string,
  logId: string,
  body: { text: string; location?: string }
) {
  return request(
    "POST",
    `/opslog/org/logs/${safeId(logId)}/entries`,
    opsLogEntryPublicSchema,
    accessToken,
    organisationId,
    body
  );
}

/** Incident categories (`GET /incidents/org/categories`). */
export async function listIncidentCategories(
  accessToken: string,
  organisationId: string
) {
  return (
    await get(
      "/incidents/org/categories",
      incidentCategoryListSchema,
      accessToken,
      organisationId
    )
  ).data;
}

/** Report a draft incident (`POST /incidents/org/incidents`). */
export function createIncident(
  accessToken: string,
  organisationId: string,
  body: {
    title: string;
    summary?: string;
    location?: string;
    category_id?: string;
    exercise?: boolean;
  }
) {
  return request(
    "POST",
    "/incidents/org/incidents",
    incidentDetailSchema,
    accessToken,
    organisationId,
    body
  );
}

/** Open a draft (`POST /incidents/org/incidents/{id}/open`). */
export function openIncident(
  accessToken: string,
  organisationId: string,
  incidentId: string
) {
  return request(
    "POST",
    `/incidents/org/incidents/${safeId(incidentId)}/open`,
    incidentDetailSchema,
    accessToken,
    organisationId
  );
}

/** Incidents, newest first (`GET /incidents/org/incidents`), optionally one status. */
export function listIncidents(
  accessToken: string,
  organisationId: string,
  status?: "draft" | "open" | "closed"
) {
  const query = new URLSearchParams({ size: "50" });
  if (status) query.set("status", status);
  return get(
    `/incidents/org/incidents?${query.toString()}`,
    incidentPageSchema,
    accessToken,
    organisationId
  );
}

/** One incident with its checks, timeline and notes (`GET /incidents/org/incidents/{id}`). */
export function getIncident(
  accessToken: string,
  organisationId: string,
  incidentId: string
) {
  return get(
    `/incidents/org/incidents/${safeId(incidentId)}`,
    incidentDetailSchema,
    accessToken,
    organisationId
  );
}

/** Record a response action on the timeline (`POST .../{id}/timeline`). */
export function createTimelineEntry(
  accessToken: string,
  organisationId: string,
  incidentId: string,
  body: { text: string }
) {
  return request(
    "POST",
    `/incidents/org/incidents/${safeId(incidentId)}/timeline`,
    incidentTimelinePublicSchema,
    accessToken,
    organisationId,
    body
  );
}

/** Close an incident (`POST .../{id}/close`); 409 while a required check is open. */
export function closeIncident(
  accessToken: string,
  organisationId: string,
  incidentId: string
) {
  return request(
    "POST",
    `/incidents/org/incidents/${safeId(incidentId)}/close`,
    incidentDetailSchema,
    accessToken,
    organisationId
  );
}

/** A log's entries, newest first (`GET /opslog/org/logs/{id}/entries`), with optional day window and search. */
export function listLogEntries(
  accessToken: string,
  organisationId: string,
  logId: string,
  filters: { from?: string; to?: string; q?: string }
) {
  const query = new URLSearchParams({ limit: "100" });
  if (filters.from) query.set("occurred_from", filters.from);
  if (filters.to) query.set("occurred_to", filters.to);
  if (filters.q) query.set("q", filters.q);
  return get(
    `/opslog/org/logs/${safeId(logId)}/entries?${query.toString()}`,
    opsLogEntryPageSchema,
    accessToken,
    organisationId
  );
}

/** One entry with its comments (`GET /opslog/org/entries/{id}`). */
export function getLogEntry(
  accessToken: string,
  organisationId: string,
  entryId: string
) {
  return get(
    `/opslog/org/entries/${safeId(entryId)}`,
    opsLogEntryDetailSchema,
    accessToken,
    organisationId
  );
}

/** Add an update to an entry (`POST /opslog/org/entries/{id}/comments`). */
export function createLogComment(
  accessToken: string,
  organisationId: string,
  entryId: string,
  body: { text: string }
) {
  return request(
    "POST",
    `/opslog/org/entries/${safeId(entryId)}/comments`,
    opsLogCommentPublicSchema,
    accessToken,
    organisationId,
    body
  );
}

/** Mark an entry as an open item, or close it (`PUT .../entries/{id}/follow-up`). */
export function setLogEntryFollowUp(
  accessToken: string,
  organisationId: string,
  entryId: string,
  open: boolean
) {
  return request(
    "PUT",
    `/opslog/org/entries/${safeId(entryId)}/follow-up`,
    opsLogEntryPublicSchema,
    accessToken,
    organisationId,
    { open }
  );
}

/** A log's shift handovers, newest first (`GET /opslog/org/logs/{id}/handovers`). */
export function listHandovers(
  accessToken: string,
  organisationId: string,
  logId: string,
  skip = 0
) {
  return get(
    `/opslog/org/logs/${safeId(logId)}/handovers?skip=${skip}`,
    opsLogHandoverListSchema,
    accessToken,
    organisationId
  );
}

/** Hand over a shift (`POST /opslog/org/logs/{id}/handovers`). */
export function createHandover(
  accessToken: string,
  organisationId: string,
  logId: string,
  body: { period_from: string; period_to: string; note?: string }
) {
  return request(
    "POST",
    `/opslog/org/logs/${safeId(logId)}/handovers`,
    opsLogHandoverPublicSchema,
    accessToken,
    organisationId,
    body
  );
}

/** One handover with its items (`GET /opslog/org/handovers/{id}`). */
export function getHandover(
  accessToken: string,
  organisationId: string,
  handoverId: string
) {
  return get(
    `/opslog/org/handovers/${safeId(handoverId)}`,
    opsLogHandoverPublicSchema,
    accessToken,
    organisationId
  );
}

/** Take over (`POST /opslog/org/handovers/{id}/acknowledge`). */
export function acknowledgeHandover(
  accessToken: string,
  organisationId: string,
  handoverId: string
) {
  return request(
    "POST",
    `/opslog/org/handovers/${safeId(handoverId)}/acknowledge`,
    opsLogHandoverPublicSchema,
    accessToken,
    organisationId
  );
}

/** Withdraw your own unacknowledged handover. */
export function takeBackHandover(
  accessToken: string,
  organisationId: string,
  handoverId: string
) {
  return request(
    "POST",
    `/opslog/org/handovers/${safeId(handoverId)}/take-back`,
    opsLogHandoverPublicSchema,
    accessToken,
    organisationId
  );
}

/** The handover as a PDF (`GET /opslog/org/handovers/{id}/pdf`), body unread. */
export async function getHandoverPdf(
  accessToken: string,
  organisationId: string,
  handoverId: string
) {
  const config = getAuthConfig();
  const response = await fetch(
    `${config.authApiBaseUrl}${config.authApiPrefix}/opslog/org/handovers/${safeId(handoverId)}/pdf`,
    {
      cache: "no-store",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "x-barrels-organisation": organisationId,
      },
      signal: AbortSignal.timeout(TIMEOUT_MS * 3),
    }
  );
  if (!response.ok) throw new OpsApiError(response.status);
  return response;
}
