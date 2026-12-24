import "server-only";
import type {
  ClientInstance,
  IncidentCheckUpdate,
  IncidentNoteCreate,
  IncidentReopen,
  IncidentWeatherSet,
} from "@barrelsgd/api-client";
import {
  incidentCategoryListSchema,
  incidentCheckPublicSchema,
  incidentDetailSchema,
  incidentNotePublicSchema,
  incidentPageSchema,
  incidentsCloseIncident,
  incidentsCreateIncident,
  incidentsCreateNote,
  incidentsCreateTimelineEntry,
  incidentsGetIncident,
  incidentsListCategories,
  incidentsListIncidents,
  incidentsOpenIncident,
  incidentsReopenIncident,
  incidentsSetWeather,
  incidentsUpdateCheck,
  incidentTimelinePublicSchema,
  myMembershipPublicSchema,
  opsLogCategoryListSchema,
  opsLogCommentPublicSchema,
  opsLogEntryDetailSchema,
  opsLogEntryPageSchema,
  opsLogEntryPublicSchema,
  opsLogHandoverListSchema,
  opsLogHandoverPublicSchema,
  opsLogListSchema,
  opslogAcknowledgeHandover,
  opslogCreateComment,
  opslogCreateEntry,
  opslogCreateHandover,
  opslogGetEntry,
  opslogGetHandover,
  opslogGetHandoverPdf,
  opslogListCategories,
  opslogListEntries,
  opslogListHandovers,
  opslogListLogs,
  opslogSetEntryFollowUp,
  opslogTakeBackHandover,
  opsPictureSchema,
  opspictureGetPicture,
  organisationsListMine,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { requestApiClient } from "@barrelsgd/auth/server";
import { z } from "zod";
import { getAuthConfig } from "@/lib/auth-config";

const TIMEOUT_MS = 10_000;
/** A PDF takes longer to make than a page takes to read. */
export const PDF_TIMEOUT_MS = TIMEOUT_MS * 3;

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
export function safeId(id: string): string {
  if (!ID_SHAPE.test(id)) throw new OpsApiError(404);
  return encodeURIComponent(id);
}

/** An API refusal as this app's error, with the API's sentence when it sent one. */
function refusal(error: unknown): unknown {
  if (!isAuthApiError(error)) return error;
  const detail = (error.body as { detail?: unknown } | undefined)?.detail;
  return new OpsApiError(
    error.status,
    typeof detail === "string" ? detail.slice(0, 300) : undefined
  );
}

/**
 * Run one generated operation with a client made for this request only, which
 * carries the person's token and, on org routes, `X-Barrels-Organisation`.
 */
export async function send<T>(
  accessToken: string,
  organisationId: string | undefined,
  operation: (client: ClientInstance) => Promise<T>,
  timeoutMs = TIMEOUT_MS
): Promise<T> {
  const client = await requestApiClient(getAuthConfig(), {
    accessToken,
    organisationId,
    timeoutMs,
  });
  try {
    return await operation(client);
  } catch (error) {
    throw refusal(error);
  }
}

/** One generated operation for an organisation, its answer checked with Zod. */
export async function orgRequest<T>(
  accessToken: string,
  organisationId: string,
  parser: { parse: (payload: unknown) => T },
  operation: (client: ClientInstance) => Promise<unknown>
): Promise<T> {
  return parser.parse(await send(accessToken, organisationId, operation));
}

/** The person's active organisation memberships (`GET /organisations/mine`). */
export async function listMyMemberships(accessToken: string) {
  const answer = await send(accessToken, undefined, (client) =>
    organisationsListMine({ client }).unwrap()
  );
  return z.array(myMembershipPublicSchema).parse(answer);
}

/** The organisation's operations picture (`GET /opspicture/org/picture`). */
export async function getPicture(accessToken: string, organisationId: string) {
  const answer = await send(accessToken, organisationId, (client) =>
    opspictureGetPicture({ client }).unwrap()
  );
  return opsPictureSchema.parse(answer);
}

/** The organisation's ops logs (`GET /opslog/org/logs`); archived ones are hidden by the caller. */
export async function listLogs(
  accessToken: string,
  organisationId: string,
  includeArchived = false
) {
  const answer = await send(accessToken, organisationId, (client) =>
    opslogListLogs({
      client,
      query: { include_archived: includeArchived || undefined },
    }).unwrap()
  );
  return opsLogListSchema.parse(answer).data;
}

/** Write an entry (`POST /opslog/org/logs/{id}/entries`). */
export async function createLogEntry(
  accessToken: string,
  organisationId: string,
  logId: string,
  body: {
    text: string;
    category_id?: string;
    location?: string;
    occurred_at?: string;
  }
) {
  const path = { log_id: safeId(logId) };
  const answer = await send(accessToken, organisationId, (client) =>
    opslogCreateEntry({ client, path, body }).unwrap()
  );
  return opsLogEntryPublicSchema.parse(answer);
}

/** The categories of one log (`GET /opslog/org/logs/{id}/categories`). */
export async function listLogCategories(
  accessToken: string,
  organisationId: string,
  logId: string,
  includeArchived = false
) {
  const path = { log_id: safeId(logId) };
  const query = { include_archived: includeArchived || undefined };
  const answer = await send(accessToken, organisationId, (client) =>
    opslogListCategories({ client, path, query }).unwrap()
  );
  return opsLogCategoryListSchema.parse(answer).data;
}

/** Incident categories (`GET /incidents/org/categories`). */
export async function listIncidentCategories(
  accessToken: string,
  organisationId: string
) {
  const answer = await send(accessToken, organisationId, (client) =>
    incidentsListCategories({ client }).unwrap()
  );
  return incidentCategoryListSchema.parse(answer).data;
}

/** Report a draft incident (`POST /incidents/org/incidents`). */
export async function createIncident(
  accessToken: string,
  organisationId: string,
  body: {
    title: string;
    summary?: string;
    location?: string;
    category_id?: string;
    occurred_at?: string;
    airport?: string;
    exercise?: boolean;
  }
) {
  const answer = await send(accessToken, organisationId, (client) =>
    incidentsCreateIncident({ client, body }).unwrap()
  );
  return incidentDetailSchema.parse(answer);
}

/** Open a draft (`POST /incidents/org/incidents/{id}/open`). */
export async function openIncident(
  accessToken: string,
  organisationId: string,
  incidentId: string
) {
  const path = { incident_id: safeId(incidentId) };
  const answer = await send(accessToken, organisationId, (client) =>
    incidentsOpenIncident({ client, path }).unwrap()
  );
  return incidentDetailSchema.parse(answer);
}

/** Incidents, newest first (`GET /incidents/org/incidents`), optionally one status. */
export async function listIncidents(
  accessToken: string,
  organisationId: string,
  status?: "draft" | "open" | "closed"
) {
  const answer = await send(accessToken, organisationId, (client) =>
    incidentsListIncidents({ client, query: { size: 50, status } }).unwrap()
  );
  return incidentPageSchema.parse(answer);
}

/** One incident with its checks, timeline and notes (`GET /incidents/org/incidents/{id}`). */
export async function getIncident(
  accessToken: string,
  organisationId: string,
  incidentId: string
) {
  const path = { incident_id: safeId(incidentId) };
  const answer = await send(accessToken, organisationId, (client) =>
    incidentsGetIncident({ client, path }).unwrap()
  );
  return incidentDetailSchema.parse(answer);
}

/** Record a response action on the timeline (`POST .../{id}/timeline`). */
export async function createTimelineEntry(
  accessToken: string,
  organisationId: string,
  incidentId: string,
  body: { text: string }
) {
  const path = { incident_id: safeId(incidentId) };
  const answer = await send(accessToken, organisationId, (client) =>
    incidentsCreateTimelineEntry({ client, path, body }).unwrap()
  );
  return incidentTimelinePublicSchema.parse(answer);
}

/** Put a weather report on an incident (`PUT .../{id}/weather`); 404 when none is found. */
export async function putIncidentWeather(
  accessToken: string,
  organisationId: string,
  incidentId: string,
  body: IncidentWeatherSet
) {
  const path = { incident_id: safeId(incidentId) };
  const answer = await send(accessToken, organisationId, (client) =>
    incidentsSetWeather({ client, path, body }).unwrap()
  );
  return incidentDetailSchema.parse(answer);
}

/** Tick or untick a checklist item (`PATCH .../{id}/checks/{check_id}`). */
export async function updateIncidentCheck(
  accessToken: string,
  organisationId: string,
  incidentId: string,
  checkId: string,
  body: IncidentCheckUpdate
) {
  const path = {
    incident_id: safeId(incidentId),
    check_id: safeId(checkId),
  };
  const answer = await send(accessToken, organisationId, (client) =>
    incidentsUpdateCheck({ client, path, body }).unwrap()
  );
  return incidentCheckPublicSchema.parse(answer);
}

/** Add a note to an incident (`POST .../{id}/notes`). */
export async function createIncidentNote(
  accessToken: string,
  organisationId: string,
  incidentId: string,
  body: IncidentNoteCreate
) {
  const path = { incident_id: safeId(incidentId) };
  const answer = await send(accessToken, organisationId, (client) =>
    incidentsCreateNote({ client, path, body }).unwrap()
  );
  return incidentNotePublicSchema.parse(answer);
}

/** Reopen a closed incident (`POST .../{id}/reopen`). */
export async function reopenIncident(
  accessToken: string,
  organisationId: string,
  incidentId: string,
  body: IncidentReopen
) {
  const path = { incident_id: safeId(incidentId) };
  const answer = await send(accessToken, organisationId, (client) =>
    incidentsReopenIncident({ client, path, body }).unwrap()
  );
  return incidentDetailSchema.parse(answer);
}

/** Close an incident (`POST .../{id}/close`); 409 while a required check is open. */
export async function closeIncident(
  accessToken: string,
  organisationId: string,
  incidentId: string
) {
  const path = { incident_id: safeId(incidentId) };
  const answer = await send(accessToken, organisationId, (client) =>
    incidentsCloseIncident({ client, path }).unwrap()
  );
  return incidentDetailSchema.parse(answer);
}

/** A log's entries, newest first (`GET /opslog/org/logs/{id}/entries`), with optional day window and search. */
export async function listLogEntries(
  accessToken: string,
  organisationId: string,
  logId: string,
  filters: { from?: string; to?: string; q?: string }
) {
  const path = { log_id: safeId(logId) };
  const query = {
    limit: 100,
    occurred_from: filters.from || undefined,
    occurred_to: filters.to || undefined,
    q: filters.q || undefined,
  };
  const answer = await send(accessToken, organisationId, (client) =>
    opslogListEntries({ client, path, query }).unwrap()
  );
  return opsLogEntryPageSchema.parse(answer);
}

/** One entry with its comments (`GET /opslog/org/entries/{id}`). */
export async function getLogEntry(
  accessToken: string,
  organisationId: string,
  entryId: string
) {
  const path = { entry_id: safeId(entryId) };
  const answer = await send(accessToken, organisationId, (client) =>
    opslogGetEntry({ client, path }).unwrap()
  );
  return opsLogEntryDetailSchema.parse(answer);
}

/** Add an update to an entry (`POST /opslog/org/entries/{id}/comments`). */
export async function createLogComment(
  accessToken: string,
  organisationId: string,
  entryId: string,
  body: { text: string }
) {
  const path = { entry_id: safeId(entryId) };
  const answer = await send(accessToken, organisationId, (client) =>
    opslogCreateComment({ client, path, body }).unwrap()
  );
  return opsLogCommentPublicSchema.parse(answer);
}

/** Mark an entry as an open item, or close it (`PUT .../entries/{id}/follow-up`). */
export async function setLogEntryFollowUp(
  accessToken: string,
  organisationId: string,
  entryId: string,
  open: boolean,
  /** The entry's `updated_at` that the person saw: an older one is refused. */
  version?: string
) {
  const path = { entry_id: safeId(entryId) };
  const body = { open, expected_updated_at: version };
  const answer = await send(accessToken, organisationId, (client) =>
    opslogSetEntryFollowUp({ client, path, body }).unwrap()
  );
  return opsLogEntryPublicSchema.parse(answer);
}

/** A log's shift handovers, newest first (`GET /opslog/org/logs/{id}/handovers`). */
export async function listHandovers(
  accessToken: string,
  organisationId: string,
  logId: string,
  skip = 0
) {
  const path = { log_id: safeId(logId) };
  const answer = await send(accessToken, organisationId, (client) =>
    opslogListHandovers({ client, path, query: { skip } }).unwrap()
  );
  return opsLogHandoverListSchema.parse(answer);
}

/** Hand over a shift (`POST /opslog/org/logs/{id}/handovers`). */
export async function createHandover(
  accessToken: string,
  organisationId: string,
  logId: string,
  body: { period_from: string; period_to: string; note?: string }
) {
  const path = { log_id: safeId(logId) };
  const answer = await send(accessToken, organisationId, (client) =>
    opslogCreateHandover({ client, path, body }).unwrap()
  );
  return opsLogHandoverPublicSchema.parse(answer);
}

/** One handover with its items (`GET /opslog/org/handovers/{id}`). */
export async function getHandover(
  accessToken: string,
  organisationId: string,
  handoverId: string
) {
  const path = { handover_id: safeId(handoverId) };
  const answer = await send(accessToken, organisationId, (client) =>
    opslogGetHandover({ client, path }).unwrap()
  );
  return opsLogHandoverPublicSchema.parse(answer);
}

/** Take over (`POST /opslog/org/handovers/{id}/acknowledge`). */
export async function acknowledgeHandover(
  accessToken: string,
  organisationId: string,
  handoverId: string
) {
  const path = { handover_id: safeId(handoverId) };
  const answer = await send(accessToken, organisationId, (client) =>
    opslogAcknowledgeHandover({ client, path }).unwrap()
  );
  return opsLogHandoverPublicSchema.parse(answer);
}

/** Withdraw your own unacknowledged handover. */
export async function takeBackHandover(
  accessToken: string,
  organisationId: string,
  handoverId: string
) {
  const path = { handover_id: safeId(handoverId) };
  const answer = await send(accessToken, organisationId, (client) =>
    opslogTakeBackHandover({ client, path }).unwrap()
  );
  return opsLogHandoverPublicSchema.parse(answer);
}

/** The handover as a PDF (`GET /opslog/org/handovers/{id}/pdf`), body unread. */
export async function getHandoverPdf(
  accessToken: string,
  organisationId: string,
  handoverId: string
) {
  const path = { handover_id: safeId(handoverId) };
  const { response } = await send(
    accessToken,
    organisationId,
    (client) => opslogGetHandoverPdf({ client, path, parseAs: "stream" }),
    PDF_TIMEOUT_MS
  );
  return response;
}
