// A volunteer's ticket list, scan sync and guest search: three calls with the invite
// and device headers, each checked against the generated schema. The secret only
// ever goes in a header. Nothing here logs a code, a name or the secret.

import {
  configureApiClient,
  eventsVolunteerGuestSearch,
  eventsVolunteerGuestSearchResponseSchema,
  eventsVolunteerScanSync,
  eventsVolunteerScanSyncResponseSchema,
  eventsVolunteerTicketList,
  eventsVolunteerTicketListResponseSchema,
  type GuestSearchResult,
  type ScanResult,
  type ScanSubmission,
  type ScanTicketList,
} from "@barrelsgd/api-client";
import { reportError } from "@/lib/report-error";
import { invalidResponse, isHttpError, problemOf } from "@/organiser/errors";

const REQUEST_TIMEOUT_MS = 20_000;

/** Why a call did not work, as the screen needs to tell the cases apart. */
export type SyncProblem =
  /** 410, or 401: the link was taken back, expired or the job ended. Clear the phone. */
  | "gone"
  /** 403: this phone is not the one the link is bound to. */
  | "other-device"
  | "rate-limited"
  | "no-signal"
  | "failed";

export type SyncOutcome<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly problem: SyncProblem };

export interface Credential {
  readonly apiOrigin: string;
  readonly device: string;
  readonly secret: string;
}

function headers(credential: Credential) {
  return {
    "X-Scan-Invite": credential.secret,
    "X-Scan-Device": credential.device,
  };
}

function fail<T>(error: unknown, area: string): SyncOutcome<T> {
  if (isHttpError(error)) {
    switch (error.status) {
      case 401:
      case 410:
        return { ok: false, problem: "gone" };
      case 403:
        return { ok: false, problem: "other-device" };
      case 429:
        return { ok: false, problem: "rate-limited" };
      default:
    }
  }
  if (problemOf(error).kind === "no-signal") {
    return { ok: false, problem: "no-signal" };
  }
  reportError(error, area);
  return { ok: false, problem: "failed" };
}

export async function fetchTicketList(
  credential: Credential
): Promise<SyncOutcome<ScanTicketList>> {
  configureApiClient({ baseURL: credential.apiOrigin, getHeaders: () => ({}) });
  try {
    const response = await eventsVolunteerTicketList({
      headers: headers(credential),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const parsed = eventsVolunteerTicketListResponseSchema.safeParse(
      response.data
    );
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, data: parsed.data };
  } catch (error) {
    return fail(error, "scan-volunteer-list");
  }
}

export async function sendScans(
  credential: Credential,
  scans: readonly ScanSubmission[]
): Promise<SyncOutcome<readonly ScanResult[]>> {
  configureApiClient({ baseURL: credential.apiOrigin, getHeaders: () => ({}) });
  try {
    const response = await eventsVolunteerScanSync({
      body: { scans: [...scans] },
      headers: headers(credential),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const parsed = eventsVolunteerScanSyncResponseSchema.safeParse(
      response.data
    );
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, data: parsed.data.results };
  } catch (error) {
    return fail(error, "scan-volunteer-sync");
  }
}

export async function searchGuests(
  credential: Credential,
  query: string
): Promise<
  SyncOutcome<{ results: readonly GuestSearchResult[]; truncated: boolean }>
> {
  configureApiClient({ baseURL: credential.apiOrigin, getHeaders: () => ({}) });
  try {
    const response = await eventsVolunteerGuestSearch({
      body: { query },
      headers: headers(credential),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const parsed = eventsVolunteerGuestSearchResponseSchema.safeParse(
      response.data
    );
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, data: parsed.data };
  } catch (error) {
    return fail(error, "scan-volunteer-search");
  }
}
