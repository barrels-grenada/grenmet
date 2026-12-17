import "server-only";

import {
  incidentCategoryListSchema,
  incidentDetailSchema,
  incidentPageSchema,
  incidentTimelinePublicSchema,
  myMembershipPublicSchema,
  opsLogEntryPublicSchema,
  opsLogListSchema,
  opsPictureSchema,
} from "@barrelsgd/api-client";
import { z } from "zod";
import { getAuthConfig } from "@/lib/auth-config";

const TIMEOUT_MS = 10_000;

export class OpsApiError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Request failed (${status})`);
    this.name = "OpsApiError";
    this.status = status;
  }
}

/**
 * Server-side GET with the person's token. The shared `authApiFetch` cannot add
 * the `X-Barrels-Organisation` header the picture route needs, so this is the
 * one place that does.
 */
async function request<T>(
  method: "GET" | "POST",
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
  if (!response.ok) throw new OpsApiError(response.status);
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
export async function listLogs(accessToken: string, organisationId: string) {
  return (
    await get("/opslog/org/logs", opsLogListSchema, accessToken, organisationId)
  ).data;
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
    `/opslog/org/logs/${encodeURIComponent(logId)}/entries`,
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
    `/incidents/org/incidents/${encodeURIComponent(incidentId)}/open`,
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
    `/incidents/org/incidents/${encodeURIComponent(incidentId)}`,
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
    `/incidents/org/incidents/${encodeURIComponent(incidentId)}/timeline`,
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
    `/incidents/org/incidents/${encodeURIComponent(incidentId)}/close`,
    incidentDetailSchema,
    accessToken,
    organisationId
  );
}
