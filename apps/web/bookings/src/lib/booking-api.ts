// Server-side calls to the Barrels Bookings public API, through the generated
// client. Import this only from Server Components, Server Actions and route
// handlers: it reads the server-only API address. Every call names the
// business by its slug, because this app serves any tenant.

import "server-only";
import type {
  BookingAvailability,
  BookingEmailCodeConfirm,
  BookingEmailCodeRequest,
  BookingEmailCodeSent,
  BookingEmailProof,
  BookingMyChoices,
  BookingPublicDetail,
  BookingPublicReceipt,
  BookingStorefront,
  BookingWaitlistCodeConfirm,
  BookingWaitlistCodeRequest,
  BookingWaitlistCodeSent,
  BookingWaitlistJoin,
  BookingWaitlistProof,
  BookingWaitlistReceipt,
} from "@barrelsgd/api-client";
import {
  bookingsCancelPublicBooking,
  bookingsConfirmEmailCode,
  bookingsConfirmWaitlistCode,
  bookingsCreatePublicBooking,
  bookingsGetAvailability,
  bookingsGetMyChoices,
  bookingsGetPublicBooking,
  bookingsGetPublicBookingIcs,
  bookingsGetStorefront,
  bookingsJoinWaitlist,
  bookingsLeaveWaitlist,
  bookingsRequestEmailCode,
  bookingsRequestWaitlistCode,
  bookingsReschedulePublicBooking,
  bookingsStopRebookReminder,
  createClient,
  ResponseError,
} from "@barrelsgd/api-client";
import { windowFrom } from "@barrelsgd/bookings-web/lib/booking-format";
import { headers } from "next/headers";
import { env } from "@/env";
import { redactRequest } from "@/lib/redact-request";
import { visitorHeaders } from "@/lib/visitor-headers";

// A signed-in account is sent as a bearer so the API can vouch for its own
// verified email (no emailed code needed). Visitors send nothing.
function bearer(accessToken: string | undefined): Record<string, string> {
  return accessToken ? { Authorization: `Bearer ${accessToken}` } : {};
}

// Next calls the API from one address, so the visitor's own address travels in
// headers the API trusts only with the shared secret (src/rate_limit.py).
async function options(accessToken?: string) {
  const visitor = visitorHeaders(
    await headers(),
    env.TRUSTED_WEB_SECRET,
    env.VISITOR_IP_PROXY_HOPS
  );
  return {
    client: createClient({
      baseURL: env.AUTH_API_URL,
      headers: { ...visitor, ...bearer(accessToken) },
    }),
  };
}

// An unknown token answers 404; a malformed one (too short) answers 422. Both
// mean "no such booking" to a visitor.
function nullOn404<T>(error: unknown): T | null {
  if (
    error instanceof ResponseError &&
    (error.status === 404 || error.status === 422)
  ) {
    return null;
  }
  throw error;
}

/** A business's services and providers; null for an unknown or switched-off slug. */
export async function getStorefront(
  slug: string
): Promise<BookingStorefront | null> {
  try {
    return await bookingsGetStorefront({
      ...(await options()),
      path: { slug },
    })
      .unwrap()
      .catch(redactRequest);
  } catch (error) {
    return nullOn404(error);
  }
}

/**
 * What the signed-in person's own earlier bookings with this business suggest:
 * a phone number and up to three recent services. The bearer is their own
 * session, so the API reads only their own history. Null for an unknown or
 * switched-off slug.
 */
export async function getMyChoices(
  slug: string,
  accessToken: string
): Promise<BookingMyChoices | null> {
  try {
    return await bookingsGetMyChoices({
      ...(await options(accessToken)),
      path: { slug },
    })
      .unwrap()
      .catch(redactRequest);
  } catch (error) {
    return nullOn404(error);
  }
}

/** Open slots for a service over the 14 days from `firstDay` (YYYY-MM-DD). */
export async function getAvailability(
  slug: string,
  serviceId: string,
  firstDay: string,
  providerId?: string,
  addOnIds: readonly string[] = []
): Promise<BookingAvailability> {
  const { lastDay } = windowFrom(firstDay);
  return bookingsGetAvailability({
    ...(await options()),
    path: { slug },
    query: {
      service_id: serviceId,
      first_day: firstDay,
      last_day: lastDay,
      ...(providerId ? { provider_id: providerId } : {}),
      ...(addOnIds.length > 0 ? { add_on_ids: [...addOnIds] } : {}),
    },
  })
    .unwrap()
    .catch(redactRequest);
}

export interface NewBooking {
  add_on_ids?: string[];
  customer_email: string;
  customer_name: string;
  customer_phone?: string;
  email_proof?: string;
  marketing_consent: boolean;
  notes?: string;
  rebook_reminder?: boolean;
  service_id: string;
  starts_at: string;
  turnstile_token?: string;
  website?: string;
}

export async function createBooking(
  slug: string,
  body: NewBooking,
  idempotencyKey: string,
  accessToken?: string
): Promise<BookingPublicReceipt> {
  return bookingsCreatePublicBooking({
    ...(await options(accessToken)),
    path: { slug },
    headers: { "Idempotency-Key": idempotencyKey },
    body,
  })
    .unwrap()
    .catch(redactRequest);
}

/** Emails a verification code when a deposit is due; `required: false` when none is needed. */
export async function requestEmailCode(
  slug: string,
  body: BookingEmailCodeRequest,
  accessToken?: string
): Promise<BookingEmailCodeSent> {
  return bookingsRequestEmailCode({
    ...(await options(accessToken)),
    path: { slug },
    body,
  })
    .unwrap()
    .catch(redactRequest);
}

/** Exchanges the emailed code for a single-use proof. */
export async function confirmEmailCode(
  slug: string,
  body: BookingEmailCodeConfirm
): Promise<BookingEmailProof> {
  return bookingsConfirmEmailCode({
    ...(await options()),
    path: { slug },
    body,
  })
    .unwrap()
    .catch(redactRequest);
}

/** Asks for the emailed code that proves an address before a waitlist join. */
export async function requestWaitlistCode(
  slug: string,
  body: BookingWaitlistCodeRequest,
  accessToken?: string
): Promise<BookingWaitlistCodeSent> {
  return bookingsRequestWaitlistCode({
    ...(await options(accessToken)),
    path: { slug },
    body,
  })
    .unwrap()
    .catch(redactRequest);
}

/** Exchanges the waitlist code for a single-use proof. */
export async function confirmWaitlistCode(
  slug: string,
  body: BookingWaitlistCodeConfirm
): Promise<BookingWaitlistProof> {
  return bookingsConfirmWaitlistCode({
    ...(await options()),
    path: { slug },
    body,
  })
    .unwrap()
    .catch(redactRequest);
}

/** Joins the waitlist for one service on one day. */
export async function joinWaitlist(
  slug: string,
  body: BookingWaitlistJoin,
  accessToken?: string
): Promise<BookingWaitlistReceipt> {
  return bookingsJoinWaitlist({
    ...(await options(accessToken)),
    path: { slug },
    body,
  })
    .unwrap()
    .catch(redactRequest);
}

// The business slug limits a readable `<REFERENCE>-<secret>` to that business
// (#2270). Omitted, it sends no parameter, which is what an older link needs.
function businessQuery(business: string | undefined) {
  return business ? { query: { business } } : {};
}

/** The customer's booking; null for an unknown, expired or cleared token. */
export async function getBooking(
  token: string,
  business?: string
): Promise<BookingPublicDetail | null> {
  try {
    return await bookingsGetPublicBooking({
      ...(await options()),
      path: { token },
      ...businessQuery(business),
    })
      .unwrap()
      .catch(redactRequest);
  } catch (error) {
    return nullOn404(error);
  }
}

/** Cancels the booking; `reason` is the customer's optional note (the business sees it). */
export async function cancelBooking(
  token: string,
  reason: string | null,
  business?: string
): Promise<BookingPublicDetail> {
  return bookingsCancelPublicBooking({
    ...(await options()),
    path: { token },
    body: reason ? { reason } : {},
    ...businessQuery(business),
  })
    .unwrap()
    .catch(redactRequest);
}

/** Switch off the reminder to book again for the booking's customer (#2075). */
export async function stopRebookReminder(token: string): Promise<void> {
  await bookingsStopRebookReminder({
    ...(await options()),
    path: { token },
  })
    .unwrap()
    .catch(redactRequest);
}

/**
 * Leave the waitlist with the link from a waitlist mail (#2161). The token is
 * only ever sent to the API; this module never logs it. A failed call (unknown,
 * expired or tampered link) throws a ResponseError whose request URL still
 * carries the token, so callers must not hand that error to an error report.
 */
export async function leaveWaitlist(token: string): Promise<void> {
  await bookingsLeaveWaitlist({
    ...(await options()),
    path: { token },
  })
    .unwrap()
    .catch(redactRequest);
}

export async function rescheduleBooking(
  token: string,
  startsAt: string,
  business?: string
): Promise<BookingPublicDetail> {
  return bookingsReschedulePublicBooking({
    ...(await options()),
    path: { token },
    body: { starts_at: startsAt },
    ...businessQuery(business),
  })
    .unwrap()
    .catch(redactRequest);
}

/** The booking as iCalendar text; null for an unknown token. */
export async function getBookingIcs(
  token: string,
  business?: string
): Promise<string | null> {
  try {
    return await bookingsGetPublicBookingIcs({
      ...(await options()),
      path: { token },
      ...businessQuery(business),
    })
      .unwrap()
      .catch(redactRequest);
  } catch (error) {
    return nullOn404(error);
  }
}
