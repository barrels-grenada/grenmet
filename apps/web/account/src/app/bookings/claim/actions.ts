"use server";

import {
  bookingsClaimGuestBookings,
  createClient,
  ResponseError,
} from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import { getAuthConfig } from "@/lib/auth-config";
import type { ClaimState } from "@/lib/claim-bookings";
import {
  ALL_FIELD,
  BOOKING_FIELD,
  CLAIM_PATH,
  EMAIL_VERIFICATION_REQUIRED_CODE,
  FAILED_MESSAGE,
  INTENT_ALL,
  INTENT_FIELD,
  MAX_CLAIM,
  NONE_CHOSEN_MESSAGE,
  RATE_LIMITED_MESSAGE,
  SIGN_IN_MESSAGE,
  UNVERIFIED_MESSAGE,
} from "@/lib/claim-bookings";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";
import { signInPath } from "@/lib/sign-in-path";

const API_PREFIX = /\/api\/v1(?=\/|$)/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function error(
  kind: "failed" | "rate_limited" | "sign_in" | "unverified",
  message: string
): ClaimState {
  if (kind === "sign_in") {
    return {
      status: "error",
      kind,
      message,
      signInUrl: signInPath(CLAIM_PATH),
    };
  }
  return { status: "error", kind, message };
}

/** An isolated client per call keeps one person's token out of shared state. */
function claimClient(accessToken: string) {
  const config = getAuthConfig();
  const client = createClient({
    baseURL: config.authApiBaseUrl,
    headers: { Authorization: `Bearer ${accessToken}` },
    options: { cache: "no-store" },
  });
  client.interceptors.request.use((request) => ({
    ...request,
    url: request.url.replace(API_PREFIX, config.authApiPrefix),
    signal: AbortSignal.timeout(15_000),
  }));
  return client;
}

function errorCode(data: unknown): string | null {
  if (typeof data !== "object" || data === null || !("code" in data)) {
    return null;
  }
  return typeof data.code === "string" ? data.code : null;
}

function refusal(caught: ResponseError): ClaimState | null {
  if (caught.status === 401) return error("sign_in", SIGN_IN_MESSAGE);
  if (
    caught.status === 403 &&
    errorCode(caught.data) === EMAIL_VERIFICATION_REQUIRED_CODE
  ) {
    return error("unverified", UNVERIFIED_MESSAGE);
  }
  if (caught.status === 429) {
    return error("rate_limited", RATE_LIMITED_MESSAGE);
  }
  return null;
}

/** Distinct, well-formed ids from one form field, at most the API's limit. */
function idsFrom(formData: FormData, field: string): string[] {
  const seen = new Set<string>();
  for (const value of formData.getAll(field)) {
    if (typeof value === "string" && UUID.test(value)) seen.add(value);
  }
  return [...seen].slice(0, MAX_CLAIM);
}

/**
 * Claim the chosen past guest bookings (ADR-0058, #2225), or every one on the
 * page for the "Claim all" button. The API answers one outcome per booking and
 * gives no reason for a refusal; nothing here adds one. Expected refusals
 * (sign-in ended, unverified email, rate limit) become messages and are not
 * reported; anything else is reported without the booking ids.
 */
export async function claimBookingsAction(
  _previous: ClaimState,
  formData: FormData
): Promise<ClaimState> {
  const all = formData.get(INTENT_FIELD) === INTENT_ALL;
  const ids = idsFrom(formData, all ? ALL_FIELD : BOOKING_FIELD);
  if (ids.length === 0) return error("failed", NONE_CHOSEN_MESSAGE);
  const session = await getSession();
  if (!session) return error("sign_in", SIGN_IN_MESSAGE);

  try {
    const result = await bookingsClaimGuestBookings({
      body: { booking_ids: ids },
      client: claimClient(session.accessToken),
    }).unwrap();
    // Only My bookings changes. The claim page keeps what it shows, so the
    // result stays beside the rows it is about.
    revalidatePath("/bookings");
    return {
      status: "done",
      results: result.results.map((item) => ({
        bookingId: item.booking_id,
        outcome: item.outcome,
      })),
    };
  } catch (caught) {
    const state = caught instanceof ResponseError ? refusal(caught) : null;
    if (state) return state;
    reportError(caught, "account-claim-bookings");
    return error("failed", FAILED_MESSAGE);
  }
}
