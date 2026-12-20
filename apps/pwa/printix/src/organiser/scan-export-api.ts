// The background scans export (#3061): start one, then read it. Both calls go
// through the organiser session and the generated schema, like every other read.
// The download link is never fetched here (the page's CSP allows only the API
// origin); the screen opens it as a plain download.

import type { TicketingScanExportPublic } from "@barrelsgd/api-client";
import {
  ticketingGetOrgScansExport,
  ticketingGetOrgScansExportResponseSchema,
  ticketingRequestOrgScansExport,
  ticketingRequestOrgScansExportResponseSchema,
} from "@barrelsgd/api-client";
import type { Outcome } from "@/organiser/errors";
import type { OrganiserSession } from "@/organiser/session";
import { settle } from "@/organiser/write-api";

const REQUEST_TIMEOUT_MS = 20_000;

function organisationHeader(organisationId: string): Record<string, string> {
  return { "X-Barrels-Organisation": organisationId };
}

/**
 * Asks the server to build the event's scan list in the background. The server
 * answers with the export already waiting for this event, if there is one.
 */
export function requestScanExport(
  session: OrganiserSession,
  organisationId: string,
  eventId: string
): Promise<Outcome<TicketingScanExportPublic>> {
  return settle(
    session,
    "organiser-request-scan-export",
    () =>
      ticketingRequestOrgScansExport({
        path: { event_id: eventId },
        headers: organisationHeader(organisationId),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    ticketingRequestOrgScansExportResponseSchema
  );
}

/** The export's status. When it is ready, the answer carries a fresh short-lived link. */
export function readScanExport(
  session: OrganiserSession,
  organisationId: string,
  eventId: string,
  exportId: string
): Promise<Outcome<TicketingScanExportPublic>> {
  return settle(
    session,
    "organiser-read-scan-export",
    () =>
      ticketingGetOrgScansExport({
        path: { event_id: eventId, export_id: exportId },
        headers: organisationHeader(organisationId),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    ticketingGetOrgScansExportResponseSchema
  );
}
