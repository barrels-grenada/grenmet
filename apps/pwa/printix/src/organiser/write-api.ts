// The organiser's write calls (ADR-0060 amendment, slices 4 and 5). Each answer
// must match the generated schema before a screen shows it. The organisation is
// named in X-Barrels-Organisation on every call.

import type {
  TicketingEventPublic,
  TicketingImportReport,
  TicketingPairingCreated,
  TicketingPairingPublic,
  TicketingTicketPage,
  TicketingTicketPublic,
} from "@barrelsgd/api-client";
import {
  ticketingCloseOrgEvent,
  ticketingCloseOrgEventResponseSchema,
  ticketingCreateOrgEvent,
  ticketingCreateOrgEventResponseSchema,
  ticketingCreateOrgPairing,
  ticketingCreateOrgPairingResponseSchema,
  ticketingImportOrgTickets,
  ticketingImportOrgTicketsResponseSchema,
  ticketingListOrgPairings,
  ticketingListOrgPairingsResponseSchema,
  ticketingListOrgTickets,
  ticketingListOrgTicketsResponseSchema,
  ticketingRevokeOrgPairing,
  ticketingRevokeOrgPairingResponseSchema,
  ticketingUnvoidOrgTicket,
  ticketingUnvoidOrgTicketResponseSchema,
  ticketingVoidOrgTicket,
  ticketingVoidOrgTicketResponseSchema,
} from "@barrelsgd/api-client";
import type { Outcome } from "@/organiser/errors";
import { failed, invalidResponse } from "@/organiser/errors";
import type { OrganiserSession } from "@/organiser/session";

const REQUEST_TIMEOUT_MS = 20_000;
/** Tickets per page on the event page. */
export const TICKETS_PAGE_SIZE = 50;

interface Parser<T> {
  safeParse: (
    data: unknown
  ) =>
    | { readonly success: true; readonly data: T }
    | { readonly success: false };
}

/** Runs one call inside the session, then checks its answer against the schema. */
export async function settle<T>(
  session: OrganiserSession,
  area: string,
  request: () => Promise<{ readonly data: unknown }>,
  parser: Parser<T>
): Promise<Outcome<T>> {
  try {
    const data = await session.call(async () => (await request()).data);
    const parsed = parser.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, value: parsed.data };
  } catch (error) {
    return failed(error, area);
  }
}

function organisationHeader(organisationId: string): Record<string, string> {
  return { "X-Barrels-Organisation": organisationId };
}

/** The organiser's create-event form, sent as the caller's organisation's event. */
export function createEvent(
  session: OrganiserSession,
  organisationId: string,
  body: {
    readonly name: string;
    readonly eventDate: string;
    readonly closesAt: string;
  }
): Promise<Outcome<TicketingEventPublic>> {
  return settle(
    session,
    "organiser-create-event",
    () =>
      ticketingCreateOrgEvent({
        body: {
          name: body.name,
          event_date: body.eventDate,
          closes_at: body.closesAt,
        },
        headers: organisationHeader(organisationId),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    ticketingCreateOrgEventResponseSchema
  );
}

export function closeEvent(
  session: OrganiserSession,
  organisationId: string,
  eventId: string
): Promise<Outcome<TicketingEventPublic>> {
  return settle(
    session,
    "organiser-close-event",
    () =>
      ticketingCloseOrgEvent({
        path: { event_id: eventId },
        headers: organisationHeader(organisationId),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    ticketingCloseOrgEventResponseSchema
  );
}

export function listTickets(
  session: OrganiserSession,
  organisationId: string,
  eventId: string,
  page: number
): Promise<Outcome<TicketingTicketPage>> {
  return settle(
    session,
    "organiser-tickets",
    () =>
      ticketingListOrgTickets({
        path: { event_id: eventId },
        query: { page, size: TICKETS_PAGE_SIZE },
        headers: organisationHeader(organisationId),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    ticketingListOrgTicketsResponseSchema
  );
}

/** Voids a valid ticket (refused once the event is closed or the ticket is in). */
export function voidTicket(
  session: OrganiserSession,
  organisationId: string,
  ticketId: string
): Promise<Outcome<TicketingTicketPublic>> {
  return settle(
    session,
    "organiser-void",
    () =>
      ticketingVoidOrgTicket({
        path: { ticket_id: ticketId },
        headers: organisationHeader(organisationId),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    ticketingVoidOrgTicketResponseSchema
  );
}

export function restoreTicket(
  session: OrganiserSession,
  organisationId: string,
  ticketId: string
): Promise<Outcome<TicketingTicketPublic>> {
  return settle(
    session,
    "organiser-restore",
    () =>
      ticketingUnvoidOrgTicket({
        path: { ticket_id: ticketId },
        headers: organisationHeader(organisationId),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    ticketingUnvoidOrgTicketResponseSchema
  );
}

/**
 * Uploads the ticket list. `dryRun` checks it and writes nothing. The file is
 * sent once and not kept: the caller holds the File only while it is on screen.
 */
export function importTickets(
  session: OrganiserSession,
  organisationId: string,
  eventId: string,
  file: File,
  dryRun: boolean
): Promise<Outcome<TicketingImportReport>> {
  return settle(
    session,
    "organiser-import",
    () =>
      ticketingImportOrgTickets({
        path: { event_id: eventId },
        query: { dry_run: dryRun },
        body: { file },
        headers: organisationHeader(organisationId),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    ticketingImportOrgTicketsResponseSchema
  );
}

export function listGateCodes(
  session: OrganiserSession,
  organisationId: string,
  eventId: string
): Promise<Outcome<TicketingPairingPublic[]>> {
  return settle(
    session,
    "organiser-gate-codes",
    () =>
      ticketingListOrgPairings({
        path: { event_id: eventId },
        headers: organisationHeader(organisationId),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    ticketingListOrgPairingsResponseSchema
  );
}

export interface NewGateCode {
  readonly allowTypedNumbers: boolean;
  /** ISO time with an offset, or undefined for the server's default. */
  readonly expiresAt: string | undefined;
  readonly gate: string;
}

/** Makes a gate code. The secret in the answer is shown once by the caller, then dropped. */
export function createGateCode(
  session: OrganiserSession,
  organisationId: string,
  eventId: string,
  code: NewGateCode
): Promise<Outcome<TicketingPairingCreated>> {
  return settle(
    session,
    "organiser-gate-code-create",
    () =>
      ticketingCreateOrgPairing({
        path: { event_id: eventId },
        body: {
          gate: code.gate,
          expires_at: code.expiresAt,
          allow_typed_numbers: code.allowTypedNumbers,
        },
        headers: organisationHeader(organisationId),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    ticketingCreateOrgPairingResponseSchema
  );
}

export function cancelGateCode(
  session: OrganiserSession,
  organisationId: string,
  pairingId: string
): Promise<Outcome<TicketingPairingPublic>> {
  return settle(
    session,
    "organiser-gate-code-cancel",
    () =>
      ticketingRevokeOrgPairing({
        path: { pairing_id: pairingId },
        headers: organisationHeader(organisationId),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    ticketingRevokeOrgPairingResponseSchema
  );
}
