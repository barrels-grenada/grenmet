// Server-side reads for the studio, through the generated client. Import only
// from Server Components: every call carries the signed-in person's bearer
// token, and organisation calls name the organisation in
// `X-Barrels-Organisation`. FastAPI re-checks membership and role on each call.
// Reads, plus the booking actions (confirm, decline, cancel, no-show, complete).

import "server-only";

import {
  type AppSubscriptionCheckoutPublic,
  type AppSubscriptionListPublic,
  authConfirmIdentityMe,
  authGetAccountSecurity,
  authSendConfirmIdentityCode,
  type BillingPortalSessionPublic,
  type BookingAgenda,
  type BookingAgendaItem,
  type BookingCalendarFeedLink,
  type BookingCalendarFeedStatus,
  type BookingClosureCreate,
  type BookingClosureCreated,
  type BookingClosurePublic,
  type BookingCustomerList,
  type BookingCustomerNoteHistory,
  type BookingCustomerNotes,
  type BookingDepositReceivedMethod,
  type BookingExceptionCreate,
  type BookingExceptionPublic,
  type BookingGalleryPhotoPublic,
  type BookingMyOrganisation,
  type BookingProfilePublic,
  type BookingProfileUpdate,
  type BookingProviderCreate,
  type BookingProviderOffer,
  type BookingProviderOfferUpdate,
  type BookingProviderPublic,
  type BookingProviderUpdate,
  type BookingServiceCreate,
  type BookingServicePublic,
  type BookingServiceUpdate,
  type BookingSettings,
  type BookingSignupCreate,
  type BookingSignupReceipt,
  type BookingStarterTemplate,
  type BookingStatus,
  type BookingStudioCreate,
  type BookingStudioDetail,
  type BookingsPricing,
  type BookingWaitlistEntry,
  type BookingWaitlistSettings,
  type BookingWorkingPeriodIn,
  type BookingWorkingPeriodPublic,
  billingCreateAppSubscriptionCheckout,
  billingCreateOrgPortalSession,
  billingGetBookingsPricing,
  billingListAppSubscriptions,
  bookingsAddGalleryPhoto,
  bookingsCancelStudioBooking,
  bookingsClearProviderOffer,
  bookingsCompleteStudioBooking,
  bookingsConfirmStudioBooking,
  bookingsCreateCalendarFeed,
  bookingsCreateClosure,
  bookingsCreateException,
  bookingsCreateExternalCalendar,
  bookingsCreateMyOrganisation,
  bookingsCreateProvider,
  bookingsCreateService,
  bookingsCreateStudioBooking,
  bookingsDeclineStudioBooking,
  bookingsDeleteClosure,
  bookingsDeleteException,
  bookingsDeleteExternalCalendar,
  bookingsGetAgenda,
  bookingsGetCalendarFeedStatus,
  bookingsGetCustomerNoteHistory,
  bookingsGetCustomerNotes,
  bookingsGetProfile,
  bookingsGetSettings,
  bookingsGetStudioBooking,
  bookingsListBusinessTemplates,
  bookingsListClosures,
  bookingsListCustomers,
  bookingsListExceptions,
  bookingsListExternalCalendars,
  bookingsListGallery,
  bookingsListMyOrganisations,
  bookingsListProviderOffers,
  bookingsListProviders,
  bookingsListServices,
  bookingsListWaitlist,
  bookingsMarkDepositReceived,
  bookingsNoShowStudioBooking,
  bookingsRecordManualDeposit,
  bookingsRefreshExternalCalendar,
  bookingsRemoveGalleryPhoto,
  bookingsRemoveWaitlistEntry,
  bookingsReorderGallery,
  bookingsReplaceWorkingHours,
  bookingsRescheduleStudioBooking,
  bookingsRotateCalendarFeed,
  bookingsSearchStudioBookings,
  bookingsSetCustomerNotes,
  bookingsSetProviderOffer,
  bookingsSetWaitlistSettings,
  bookingsUndoDepositReceived,
  bookingsUpdateExternalCalendar,
  bookingsUpdateProvider,
  bookingsUpdateService,
  bookingsUpsertProfile,
  createClient,
  type ExternalCalendarFeedCreate,
  type ExternalCalendarFeedPublic,
  type ExternalCalendarFeedUpdate,
  type ManualMethod,
  type MerchantAccountListPublic,
  type MerchantAccountPublic,
  type MerchantAccountUpsert,
  type PaymentCheckoutPublic,
  type PaymentRefundPublic,
  paymentsListMerchantAccounts,
  paymentsRecordWipayRefund,
  paymentsSaveMerchantAccount,
  paymentsStartWipayTestCheckout,
  ResponseError,
  type StoredFile,
  storageCompleteUpload,
  storageCreateUpload,
  type UploadTicket,
} from "@barrelsgd/api-client";
import { headers } from "next/headers";
import { cache } from "react";
import { env } from "@/env";
import { getAuthConfig } from "@/lib/auth-config";
import { redactRequest, redactRequestAndQuery } from "@/lib/redact-request";
import { DEFAULT_TIMEZONE, isUuid } from "@/lib/studio-view";
import { visitorHeaders } from "@/lib/visitor-headers";
import { WAITLIST_MAX_PAGES, WAITLIST_PAGE_SIZE } from "./waitlist-paging";

/** Used only when the business has no profile yet; matches the Settings page. */
const DEFAULT_CURRENCY = "XCD";
const LOGO_PURPOSE = "booking-logo";
const COVER_PURPOSE = "booking-cover";
const GALLERY_PURPOSE = "booking-gallery";
const API_PREFIX = /\/api\/v1(?=\/|$)/u;
const TIMEOUT_MS = 10_000;

function studioClient(
  accessToken: string,
  organisationId?: string,
  extraHeaders: Record<string, string> = {}
) {
  const config = getAuthConfig();
  // An isolated instance keeps one user's bearer token out of shared server state.
  const client = createClient({
    baseURL: config.authApiBaseUrl,
    headers: {
      ...extraHeaders,
      Authorization: `Bearer ${accessToken}`,
      ...(organisationId ? { "X-Barrels-Organisation": organisationId } : {}),
    },
    options: { cache: "no-store" },
  });
  client.interceptors.request.use((request) => ({
    ...request,
    url: request.url.replace(API_PREFIX, config.authApiPrefix),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }));
  return client;
}

/** Organisations the person belongs to with a role that can use bookings. */
export const listMyOrganisations = cache(
  (accessToken: string): Promise<BookingMyOrganisation[]> =>
    bookingsListMyOrganisations({ client: studioClient(accessToken) })
      .unwrap()
      .catch(redactRequest)
);

/** The fixed starter templates a new business can begin from (ADR-0066). */
export function listBusinessTemplates(
  accessToken: string
): Promise<BookingStarterTemplate[]> {
  return bookingsListBusinessTemplates({ client: studioClient(accessToken) })
    .unwrap()
    .catch(redactRequest);
}

/**
 * The person signs their own business up (ADR-0066). The key makes a retry
 * safe: the same key and body replay the first answer.
 */
export async function createMyBusiness(
  accessToken: string,
  idempotencyKey: string,
  body: BookingSignupCreate
): Promise<BookingSignupReceipt> {
  // The visitor's own address, so the API's 3-an-hour limit counts the person and
  // not this server (#2050), as `business-signup.ts` does for the status read.
  const extraHeaders = visitorHeaders(
    await headers(),
    env.TRUSTED_WEB_SECRET,
    env.VISITOR_IP_PROXY_HOPS
  );
  return bookingsCreateMyOrganisation({
    client: studioClient(accessToken, undefined, extraHeaders),
    headers: { "Idempotency-Key": idempotencyKey },
    body,
  })
    .unwrap()
    .catch(redactRequest);
}

/**
 * The organisation behind a URL slug, taken from the person's own list. The id
 * is never read from the URL, so a guessed slug for another business is null.
 */
export async function findOrganisation(
  accessToken: string,
  slug: string
): Promise<BookingMyOrganisation | null> {
  const organisations = await listMyOrganisations(accessToken);
  return organisations.find((item) => item.slug === slug) ?? null;
}

/**
 * The organisation's Barrels app subscriptions (ADR-0065), newest first. The list
 * also holds other apps' rows, so callers pick their own app. The whole body is
 * returned: `purchasable` lists the `plan_key:currency` pairs a checkout can start
 * now (empty until billing is configured). Organisation admins and owners only
 * (FastAPI decides).
 */
export function listAppSubscriptions(
  accessToken: string,
  organisationId: string
): Promise<AppSubscriptionListPublic> {
  return billingListAppSubscriptions({
    client: studioClient(accessToken, organisationId),
  })
    .unwrap()
    .catch(redactRequest);
}

/**
 * Starts (or resumes, while the Checkout is open) the plan's hosted Checkout and
 * returns its URL. The caller redirects; this never follows the link itself.
 */
export function startAppSubscriptionCheckout(
  accessToken: string,
  organisationId: string,
  planKey: string,
  choice: { premium: boolean; staffLogins: number }
): Promise<AppSubscriptionCheckoutPublic> {
  return billingCreateAppSubscriptionCheckout({
    body: {
      plan_key: planKey,
      currency: "XCD",
      staff_logins: choice.staffLogins,
      premium: choice.premium,
    },
    client: studioClient(accessToken, organisationId),
  })
    .unwrap()
    .catch(redactRequest);
}

/**
 * The Bookings price list with a worked monthly quote for the chosen staff logins
 * and Premium (#2898). Public and the one source of the amounts; no token is sent.
 */
export function getBookingsPricing(choice: {
  premium: boolean;
  staffLogins: number;
}): Promise<BookingsPricing> {
  const config = getAuthConfig();
  const client = createClient({
    baseURL: config.authApiBaseUrl,
    options: { cache: "no-store" },
  });
  client.interceptors.request.use((request) => ({
    ...request,
    url: request.url.replace(API_PREFIX, config.authApiPrefix),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }));
  return billingGetBookingsPricing({
    client,
    query: { staff_logins: choice.staffLogins, premium: choice.premium },
  })
    .unwrap()
    .catch(redactRequestAndQuery);
}

/**
 * The Stripe Customer Portal session for this organisation's own customer (cancel,
 * card, invoices). The caller redirects after checking the host; this never follows it.
 */
export function createBillingPortalSession(
  accessToken: string,
  organisationId: string
): Promise<BillingPortalSessionPublic> {
  return billingCreateOrgPortalSession({
    client: studioClient(accessToken, organisationId),
  })
    .unwrap()
    .catch(redactRequest);
}

export interface AgendaQuery {
  fromDate: string;
  limit?: number;
  offset?: number;
  providerId?: string;
  statuses?: BookingStatus[];
  toDate: string;
}

export function getAgenda(
  accessToken: string,
  organisationId: string,
  query: AgendaQuery
): Promise<BookingAgenda> {
  return bookingsGetAgenda({
    client: studioClient(accessToken, organisationId),
    query: {
      from_date: query.fromDate,
      to_date: query.toDate,
      limit: query.limit ?? 500,
      offset: query.offset ?? 0,
      ...(query.providerId ? { provider_id: query.providerId } : {}),
      ...(query.statuses?.length ? { status: query.statuses } : {}),
    },
  })
    .unwrap()
    .catch(redactRequest);
}

/** The booking whose short reference is `reference` (case and spaces ignored), as a list of at most one. */
export function searchBookingsByReference(
  accessToken: string,
  organisationId: string,
  reference: string
): Promise<BookingAgendaItem[]> {
  return bookingsSearchStudioBookings({
    client: studioClient(accessToken, organisationId),
    query: { reference },
  })
    .unwrap()
    .catch(redactRequest);
}

/**
 * The booking a Studio address names (#1952): its id (older addresses) or its
 * short reference, found with the reference search inside this business only.
 * Null when nothing matches; the caller has checked the address's shape.
 */
export async function getBookingByAddress(
  accessToken: string,
  organisationId: string,
  address: string
): Promise<BookingStudioDetail | null> {
  if (isUuid(address)) {
    return await getBooking(accessToken, organisationId, address);
  }
  const [match] = await searchBookingsByReference(
    accessToken,
    organisationId,
    address
  );
  return match ? await getBooking(accessToken, organisationId, match.id) : null;
}

/** Customers shown on one page of the studio's list. */
export const CUSTOMERS_PAGE_SIZE = 50;

interface CustomersQuery {
  offset?: number;
  /** Part of a name, email or phone; blank lists everyone. */
  search?: string;
  /**
   * The visitor headers (`visitorHeaders`), so the API's rate limit (30 a
   * minute) counts the person, not this server.
   */
  visitor?: Record<string, string>;
}

/**
 * One page of the business's customers (who has a booking coming up first).
 * The search is personal data, so a failure drops the query string from the
 * error before it travels anywhere.
 */
export function listCustomers(
  accessToken: string,
  organisationId: string,
  query: CustomersQuery = {}
): Promise<BookingCustomerList> {
  return bookingsListCustomers({
    client: studioClient(accessToken, organisationId, query.visitor),
    query: {
      limit: CUSTOMERS_PAGE_SIZE,
      offset: query.offset ?? 0,
      ...(query.search ? { q: query.search } : {}),
    },
  })
    .unwrap()
    .catch(redactRequestAndQuery);
}

/** The business's providers, for the agenda filter and names. */
export function listProviders(
  accessToken: string,
  organisationId: string
): Promise<BookingProviderPublic[]> {
  return bookingsListProviders({
    client: studioClient(accessToken, organisationId),
  })
    .unwrap()
    .catch(redactRequest);
}

/** The business's services, for the new-booking form. */
export function listServices(
  accessToken: string,
  organisationId: string
): Promise<BookingServicePublic[]> {
  return bookingsListServices({
    client: studioClient(accessToken, organisationId),
  })
    .unwrap()
    .catch(redactRequest);
}

/**
 * The business's timezone, currency and public booking address (`publicSlug`,
 * the path customers use; it can differ from the studio slug) from its booking
 * profile: "today" is the day on the business's calendar, and prices show in
 * its currency. A business without a profile yet has none of them (404); the
 * defaults and a null address keep the page working instead of failing.
 */
export async function getBusinessProfile(
  accessToken: string,
  organisationId: string
): Promise<{ currency: string; timezone: string; publicSlug: string | null }> {
  const fallback = {
    currency: DEFAULT_CURRENCY,
    publicSlug: null,
    timezone: DEFAULT_TIMEZONE,
  };
  try {
    const profile = await bookingsGetProfile({
      client: studioClient(accessToken, organisationId),
    })
      .unwrap()
      .catch(redactRequest);
    return {
      currency: profile.currency ?? DEFAULT_CURRENCY,
      publicSlug: profile.public_slug || null,
      timezone: profile.timezone ?? DEFAULT_TIMEZONE,
    };
  } catch (error) {
    if (ResponseError.is(error) && error.status === 404) {
      return fallback;
    }
    throw error;
  }
}

export async function getBusinessTimezone(
  accessToken: string,
  organisationId: string
): Promise<string> {
  return (await getBusinessProfile(accessToken, organisationId)).timezone;
}

/**
 * The whole saved booking profile, or null when the business has none yet
 * (404). Section saves read it first: the API's profile write replaces every
 * field, so a section must send the stored values of the sections it leaves out.
 */
export async function getProfile(
  accessToken: string,
  organisationId: string
): Promise<BookingProfilePublic | null> {
  try {
    return await bookingsGetProfile({
      client: studioClient(accessToken, organisationId),
    })
      .unwrap()
      .catch(redactRequest);
  } catch (error) {
    if (ResponseError.is(error) && error.status === 404) {
      return null;
    }
    throw error;
  }
}

/** Enters a phone or walk-in booking. The key makes a retry safe. */
export function createStudioBooking(
  accessToken: string,
  organisationId: string,
  idempotencyKey: string,
  body: BookingStudioCreate
): Promise<BookingStudioDetail> {
  return bookingsCreateStudioBooking({
    client: studioClient(accessToken, organisationId),
    headers: { "Idempotency-Key": idempotencyKey },
    body,
  })
    .unwrap()
    .catch(redactRequest);
}

/** One booking with customer and timeline; null for an unknown id. */
export async function getBooking(
  accessToken: string,
  organisationId: string,
  bookingId: string
): Promise<BookingStudioDetail | null> {
  try {
    return await bookingsGetStudioBooking({
      client: studioClient(accessToken, organisationId),
      path: { booking_id: bookingId },
    })
      .unwrap()
      .catch(redactRequest);
  } catch (error) {
    if (
      ResponseError.is(error) &&
      (error.status === 404 || error.status === 422)
    ) {
      return null;
    }
    throw error;
  }
}

// --- actions -----------------------------------------------------------------
// Each returns the updated booking. FastAPI decides role and legal transitions
// and answers 403 / 409; callers turn those into messages (studio-errors.ts).

function actionTarget(
  accessToken: string,
  organisationId: string,
  bookingId: string
) {
  return {
    client: studioClient(accessToken, organisationId),
    path: { booking_id: bookingId },
  };
}

export function confirmBooking(
  accessToken: string,
  organisationId: string,
  bookingId: string
): Promise<BookingStudioDetail> {
  return bookingsConfirmStudioBooking(
    actionTarget(accessToken, organisationId, bookingId)
  )
    .unwrap()
    .catch(redactRequest);
}

/** Moves a pending or confirmed booking to a new start (UTC ISO). */
export function rescheduleBooking(
  accessToken: string,
  organisationId: string,
  bookingId: string,
  startsAt: string
): Promise<BookingStudioDetail> {
  return bookingsRescheduleStudioBooking({
    ...actionTarget(accessToken, organisationId, bookingId),
    body: { starts_at: startsAt },
  })
    .unwrap()
    .catch(redactRequest);
}

export function declineBooking(
  accessToken: string,
  organisationId: string,
  bookingId: string,
  reason: string
): Promise<BookingStudioDetail> {
  return bookingsDeclineStudioBooking({
    ...actionTarget(accessToken, organisationId, bookingId),
    body: { reason },
  })
    .unwrap()
    .catch(redactRequest);
}

export function cancelBooking(
  accessToken: string,
  organisationId: string,
  bookingId: string,
  input: { reason: string; refundDeposit?: boolean }
): Promise<BookingStudioDetail> {
  return bookingsCancelStudioBooking({
    ...actionTarget(accessToken, organisationId, bookingId),
    body: {
      reason: input.reason,
      ...(input.refundDeposit === undefined
        ? {}
        : { refund_deposit: input.refundDeposit }),
    },
  })
    .unwrap()
    .catch(redactRequest);
}

export function markNoShow(
  accessToken: string,
  organisationId: string,
  bookingId: string
): Promise<BookingStudioDetail> {
  return bookingsNoShowStudioBooking(
    actionTarget(accessToken, organisationId, bookingId)
  )
    .unwrap()
    .catch(redactRequest);
}

export function markCompleted(
  accessToken: string,
  organisationId: string,
  bookingId: string
): Promise<BookingStudioDetail> {
  return bookingsCompleteStudioBooking(
    actionTarget(accessToken, organisationId, bookingId)
  )
    .unwrap()
    .catch(redactRequest);
}

/**
 * Records a deposit taken outside Stripe. The key makes a retry safe: the same
 * key and body replays the first answer instead of recording twice.
 */
export function recordManualDeposit(
  accessToken: string,
  organisationId: string,
  bookingId: string,
  idempotencyKey: string,
  input: { method: ManualMethod; reference?: string }
): Promise<BookingStudioDetail> {
  return bookingsRecordManualDeposit({
    ...actionTarget(accessToken, organisationId, bookingId),
    headers: { "Idempotency-Key": idempotencyKey },
    body: {
      method: input.method,
      ...(input.reference ? { reference: input.reference } : {}),
    },
  })
    .unwrap()
    .catch(redactRequest);
}

/**
 * Marks a deposit paid to the business as received (#1869). The amount is the
 * booking's own; no money moves through Barrels. `receivedAt` (UTC ISO) is left
 * out for "now".
 */
export function markDepositReceived(
  accessToken: string,
  organisationId: string,
  bookingId: string,
  input: {
    method: BookingDepositReceivedMethod;
    receivedAt?: string;
    reference?: string;
  }
): Promise<BookingStudioDetail> {
  return bookingsMarkDepositReceived({
    ...actionTarget(accessToken, organisationId, bookingId),
    body: {
      method: input.method,
      ...(input.reference ? { reference: input.reference } : {}),
      ...(input.receivedAt ? { received_at: input.receivedAt } : {}),
    },
  })
    .unwrap()
    .catch(redactRequest);
}

/**
 * Records a refund the business made in its WiPay dashboard (WiPay has no refund API).
 * The API keys it on the WiPay reference, so a repeat is the same refund.
 */
export function recordWipayRefund(
  accessToken: string,
  organisationId: string,
  intentId: string,
  input: {
    amountMinor: number;
    reason: string;
    refundedOn: string;
    wipayReference: string;
  }
): Promise<PaymentRefundPublic> {
  return paymentsRecordWipayRefund({
    client: studioClient(accessToken, organisationId),
    path: { intent_id: intentId },
    body: {
      amount_minor: input.amountMinor,
      reason: input.reason,
      refunded_on: input.refundedOn,
      wipay_reference: input.wipayReference,
    },
  })
    .unwrap()
    .catch(redactRequest);
}

/** Takes back a deposit receipt recorded in error (audited by the API). */
export function undoDepositReceived(
  accessToken: string,
  organisationId: string,
  bookingId: string
): Promise<BookingStudioDetail> {
  return bookingsUndoDepositReceived(
    actionTarget(accessToken, organisationId, bookingId)
  )
    .unwrap()
    .catch(redactRequest);
}

// --- settings ----------------------------------------------------------------
// Owners and admins change them; FastAPI answers 403 to anyone else.

/** Profile, services, providers with hours, and whether deposits are collected. */
export function getSettings(
  accessToken: string,
  organisationId: string
): Promise<BookingSettings> {
  return bookingsGetSettings({
    client: studioClient(accessToken, organisationId),
  })
    .unwrap()
    .catch(redactRequest);
}

/** Creates or replaces the whole booking profile (the API's PUT has no partial form). */
export function saveProfile(
  accessToken: string,
  organisationId: string,
  body: BookingProfileUpdate
): Promise<BookingProfilePublic> {
  return bookingsUpsertProfile({
    client: studioClient(accessToken, organisationId),
    body,
  })
    .unwrap()
    .catch(redactRequest);
}

/** What "Confirm it's you" asks this account for (#3618): a password and/or a code. */
export function getConfirmNeeds(
  accessToken: string
): Promise<{ hasPassword: boolean; twoStep: boolean }> {
  return authGetAccountSecurity({ client: studioClient(accessToken) })
    .unwrap()
    .then((security) => ({
      hasPassword: security.has_password,
      twoStep: security.totp_enabled,
    }))
    .catch(redactRequest);
}

/** Emails the 6-digit code an account with no password confirms with. */
export function sendConfirmCode(accessToken: string): Promise<unknown> {
  return authSendConfirmIdentityCode({ client: studioClient(accessToken) })
    .unwrap()
    .catch(redactRequest);
}

/** "Confirm it's you": stamps this session for AUTH_STEP_UP_MAX_AGE_MINUTES. */
export function confirmIdentity(
  accessToken: string,
  body: { password?: string; email_code?: string; code?: string }
): Promise<unknown> {
  return authConfirmIdentityMe({ client: studioClient(accessToken), body })
    .unwrap()
    .catch(redactRequest);
}

/**
 * The business's payment accounts (WiPay). Owners and admins only: the API
 * answers a member with 403. Secrets are never in the answer.
 */
export function listMerchantAccounts(
  accessToken: string,
  organisationId: string
): Promise<MerchantAccountListPublic> {
  return paymentsListMerchantAccounts({
    client: studioClient(accessToken, organisationId),
  })
    .unwrap()
    .catch(redactRequest);
}

/**
 * Saves the WiPay account. A secret left out keeps the stored one; the answer
 * carries only the public flags.
 */
export function saveWipayAccount(
  accessToken: string,
  organisationId: string,
  body: MerchantAccountUpsert
): Promise<MerchantAccountPublic> {
  return paymentsSaveMerchantAccount({
    client: studioClient(accessToken, organisationId),
    path: { provider: "wipay" },
    body,
  })
    .unwrap()
    .catch(redactRequest);
}

/** Starts the sandbox test checkout (1.00 XCD, no booking). Returns WiPay's page. */
export function startWipayTestCheckout(
  accessToken: string,
  organisationId: string
): Promise<PaymentCheckoutPublic> {
  return paymentsStartWipayTestCheckout({
    client: studioClient(accessToken, organisationId),
  })
    .unwrap()
    .catch(redactRequest);
}

/** Whether the business has a calendar feed (owners and admins only; no address). */
export function getCalendarFeedStatus(
  accessToken: string,
  organisationId: string
): Promise<BookingCalendarFeedStatus> {
  return bookingsGetCalendarFeedStatus({
    client: studioClient(accessToken, organisationId),
  })
    .unwrap()
    .catch(redactRequest);
}

/** Makes the calendar feed. The address comes back here and nowhere else. */
export function createCalendarFeed(
  accessToken: string,
  organisationId: string
): Promise<BookingCalendarFeedLink> {
  return bookingsCreateCalendarFeed({
    client: studioClient(accessToken, organisationId),
  })
    .unwrap()
    .catch(redactRequest);
}

/** Replaces the feed's address; the old one stops working at once. */
export function rotateCalendarFeed(
  accessToken: string,
  organisationId: string
): Promise<BookingCalendarFeedLink> {
  return bookingsRotateCalendarFeed({
    client: studioClient(accessToken, organisationId),
  })
    .unwrap()
    .catch(redactRequest);
}

/**
 * The organisation's external calendar feeds (#1977), one per provider at most.
 * Members can read them; the address comes back masked to its host.
 */
export function listExternalCalendars(
  accessToken: string,
  organisationId: string
): Promise<ExternalCalendarFeedPublic[]> {
  return bookingsListExternalCalendars({
    client: studioClient(accessToken, organisationId),
  })
    .unwrap()
    .catch(redactRequest);
}

/**
 * Connects a provider's ICS calendar. The URL is a secret: it travels only in
 * this request body and is never echoed back (the response masks it).
 */
export function createExternalCalendar(
  accessToken: string,
  organisationId: string,
  body: ExternalCalendarFeedCreate
): Promise<ExternalCalendarFeedPublic> {
  return bookingsCreateExternalCalendar({
    client: studioClient(accessToken, organisationId),
    body,
  })
    .unwrap()
    .catch(redactRequest);
}

/** Turns a feed on or off (its last busy time keeps blocking while it is stale). */
export function updateExternalCalendar(
  accessToken: string,
  organisationId: string,
  feedId: string,
  body: ExternalCalendarFeedUpdate
): Promise<ExternalCalendarFeedPublic> {
  return bookingsUpdateExternalCalendar({
    client: studioClient(accessToken, organisationId),
    path: { feed_id: feedId },
    body,
  })
    .unwrap()
    .catch(redactRequest);
}

export function deleteExternalCalendar(
  accessToken: string,
  organisationId: string,
  feedId: string
): Promise<void> {
  return bookingsDeleteExternalCalendar({
    client: studioClient(accessToken, organisationId),
    path: { feed_id: feedId },
  })
    .unwrap()
    .then(() => undefined)
    .catch(redactRequest);
}

/** Reads the calendar now. 409 when it was read in the last minute. */
export function refreshExternalCalendar(
  accessToken: string,
  organisationId: string,
  feedId: string
): Promise<ExternalCalendarFeedPublic> {
  return bookingsRefreshExternalCalendar({
    client: studioClient(accessToken, organisationId),
    path: { feed_id: feedId },
  })
    .unwrap()
    .catch(redactRequest);
}

/** Step 1 of a logo upload: a presigned PUT for a `booking-logo` of this business. */
export function createLogoUpload(
  accessToken: string,
  organisationId: string,
  body: { content_type: string; size_bytes: number }
): Promise<UploadTicket> {
  return storageCreateUpload({
    client: studioClient(accessToken, organisationId),
    body: { app: "bookings", purpose: LOGO_PURPOSE, ...body },
  })
    .unwrap()
    .catch(redactRequest);
}

/** The business's gallery photographs, in the order it arranged them. */
export function listGallery(
  accessToken: string,
  organisationId: string
): Promise<BookingGalleryPhotoPublic[]> {
  return bookingsListGallery({
    client: studioClient(accessToken, organisationId),
  })
    .unwrap()
    .catch(redactRequest);
}

/** Puts one finished `booking-gallery` upload at the end of the gallery. */
export function addGalleryPhoto(
  accessToken: string,
  organisationId: string,
  fileId: string
): Promise<BookingGalleryPhotoPublic> {
  return bookingsAddGalleryPhoto({
    client: studioClient(accessToken, organisationId),
    body: { file_id: fileId },
  })
    .unwrap()
    .catch(redactRequest);
}

/** Sets the gallery order: each photograph's `sort_order` becomes its position. */
export function reorderGallery(
  accessToken: string,
  organisationId: string,
  ids: string[]
): Promise<BookingGalleryPhotoPublic[]> {
  return bookingsReorderGallery({
    client: studioClient(accessToken, organisationId),
    body: { ids },
  })
    .unwrap()
    .catch(redactRequest);
}

/** Takes one photograph out; the API closes the gap it leaves in the order. */
export function removeGalleryPhoto(
  accessToken: string,
  organisationId: string,
  photoId: string
): Promise<void> {
  return bookingsRemoveGalleryPhoto({
    client: studioClient(accessToken, organisationId),
    path: { photo_id: photoId },
  })
    .unwrap()
    .then(() => undefined)
    .catch(redactRequest);
}

/** Step 1 of a gallery photograph upload: a presigned PUT for `booking-gallery`. */
export function createGalleryUpload(
  accessToken: string,
  organisationId: string,
  body: { content_type: string; size_bytes: number }
): Promise<UploadTicket> {
  return storageCreateUpload({
    client: studioClient(accessToken, organisationId),
    body: { app: "bookings", purpose: GALLERY_PURPOSE, ...body },
  })
    .unwrap()
    .catch(redactRequest);
}

/** Step 1 of a cover photo upload: a presigned PUT for a `booking-cover` of this business. */
export function createCoverUpload(
  accessToken: string,
  organisationId: string,
  body: { content_type: string; size_bytes: number }
): Promise<UploadTicket> {
  return storageCreateUpload({
    client: studioClient(accessToken, organisationId),
    body: { app: "bookings", purpose: COVER_PURPOSE, ...body },
  })
    .unwrap()
    .catch(redactRequest);
}

/**
 * Step 3 of a logo or cover photo upload: the API confirms the bytes arrived;
 * returns the file. (The confirm call is the same for every purpose.)
 */
export function completeLogoUpload(
  accessToken: string,
  organisationId: string,
  uploadId: string
): Promise<StoredFile> {
  return storageCompleteUpload({
    client: studioClient(accessToken, organisationId),
    path: { upload_id: uploadId },
  })
    .unwrap()
    .catch(redactRequest);
}

export function createService(
  accessToken: string,
  organisationId: string,
  body: BookingServiceCreate
): Promise<BookingServicePublic> {
  return bookingsCreateService({
    client: studioClient(accessToken, organisationId),
    body,
  })
    .unwrap()
    .catch(redactRequest);
}

export function updateService(
  accessToken: string,
  organisationId: string,
  serviceId: string,
  body: BookingServiceUpdate
): Promise<BookingServicePublic> {
  return bookingsUpdateService({
    client: studioClient(accessToken, organisationId),
    path: { service_id: serviceId },
    body,
  })
    .unwrap()
    .catch(redactRequest);
}

export function createProvider(
  accessToken: string,
  organisationId: string,
  body: BookingProviderCreate
): Promise<BookingProviderPublic> {
  return bookingsCreateProvider({
    client: studioClient(accessToken, organisationId),
    body,
  })
    .unwrap()
    .catch(redactRequest);
}

export function updateProvider(
  accessToken: string,
  organisationId: string,
  providerId: string,
  body: BookingProviderUpdate
): Promise<BookingProviderPublic> {
  return bookingsUpdateProvider({
    client: studioClient(accessToken, organisationId),
    path: { provider_id: providerId },
    body,
  })
    .unwrap()
    .catch(redactRequest);
}

/** A provider's own prices and lengths: only the services they override. */
export function listProviderOffers(
  accessToken: string,
  organisationId: string,
  providerId: string
): Promise<BookingProviderOffer[]> {
  return bookingsListProviderOffers({
    client: studioClient(accessToken, organisationId),
    path: { provider_id: providerId },
  })
    .unwrap()
    .catch(redactRequest);
}

/** Sets a provider's own price and/or length for a service; a null field means the service's own. */
export function setProviderOffer(
  accessToken: string,
  organisationId: string,
  providerId: string,
  serviceId: string,
  body: BookingProviderOfferUpdate
): Promise<BookingProviderOffer> {
  return bookingsSetProviderOffer({
    client: studioClient(accessToken, organisationId),
    path: { provider_id: providerId, service_id: serviceId },
    body,
  })
    .unwrap()
    .catch(redactRequest);
}

/** Clears a provider's own price and length for a service. */
export function clearProviderOffer(
  accessToken: string,
  organisationId: string,
  providerId: string,
  serviceId: string
): Promise<void> {
  return bookingsClearProviderOffer({
    client: studioClient(accessToken, organisationId),
    path: { provider_id: providerId, service_id: serviceId },
  })
    .unwrap()
    .then(() => undefined)
    .catch(redactRequest);
}

/** Replaces a provider's whole week; no periods on a day is a day off. */
export function replaceHours(
  accessToken: string,
  organisationId: string,
  providerId: string,
  periods: BookingWorkingPeriodIn[]
): Promise<BookingWorkingPeriodPublic[]> {
  return bookingsReplaceWorkingHours({
    client: studioClient(accessToken, organisationId),
    path: { provider_id: providerId },
    body: { periods },
  })
    .unwrap()
    .catch(redactRequest);
}

// --- closed days (whole-business closures, BK-20) ----------------------------------
// Every provider is closed on these local days. Existing bookings inside a new
// closure are reported back, never cancelled.

/** The business's closures, earliest first. `size` is the API's page limit (1000 at most). */
export function listClosures(
  accessToken: string,
  organisationId: string,
  size: number,
  endsOnFrom?: string
): Promise<BookingClosurePublic[]> {
  return bookingsListClosures({
    client: studioClient(accessToken, organisationId),
    query:
      endsOnFrom === undefined ? { size } : { size, ends_on_from: endsOnFrom },
  })
    .unwrap()
    .catch(redactRequest);
}

export function createClosure(
  accessToken: string,
  organisationId: string,
  body: BookingClosureCreate
): Promise<BookingClosureCreated> {
  return bookingsCreateClosure({
    client: studioClient(accessToken, organisationId),
    body,
  })
    .unwrap()
    .catch(redactRequest);
}

export function deleteClosure(
  accessToken: string,
  organisationId: string,
  closureId: string
): Promise<void> {
  return bookingsDeleteClosure({
    client: studioClient(accessToken, organisationId),
    path: { closure_id: closureId },
  })
    .unwrap()
    .then(() => undefined)
    .catch(redactRequest);
}

// --- time off (provider exceptions) --------------------------------------------
// Time off blocks bookings and extra hours open times outside the weekly plan.
// The API has no update: a change is a delete and a new add.

/**
 * One provider's time off and extra hours that end after `startsFrom` and
 * start before `endsBefore` (both ISO instants; `endsBefore` is optional).
 */
export function listExceptions(
  accessToken: string,
  organisationId: string,
  providerId: string,
  startsFrom: string,
  endsBefore?: string
): Promise<BookingExceptionPublic[]> {
  return bookingsListExceptions({
    client: studioClient(accessToken, organisationId),
    path: { provider_id: providerId },
    query: {
      starts_from: startsFrom,
      ...(endsBefore ? { ends_before: endsBefore } : {}),
    },
  })
    .unwrap()
    .catch(redactRequest);
}

export function createException(
  accessToken: string,
  organisationId: string,
  providerId: string,
  body: BookingExceptionCreate
): Promise<BookingExceptionPublic> {
  return bookingsCreateException({
    client: studioClient(accessToken, organisationId),
    path: { provider_id: providerId },
    body,
  })
    .unwrap()
    .catch(redactRequest);
}

export function deleteException(
  accessToken: string,
  organisationId: string,
  exceptionId: string
): Promise<void> {
  return bookingsDeleteException({
    client: studioClient(accessToken, organisationId),
    path: { exception_id: exceptionId },
  })
    .unwrap()
    .then(() => undefined)
    .catch(redactRequest);
}

/**
 * The business's private notes about a customer (#2054). Signed-in members only;
 * the API refuses keys. The text is never logged or reported.
 */
export function getCustomerNotes(
  accessToken: string,
  organisationId: string,
  customerId: string
): Promise<BookingCustomerNotes> {
  return bookingsGetCustomerNotes({
    client: studioClient(accessToken, organisationId),
    path: { customer_id: customerId },
  })
    .unwrap()
    .catch(redactRequest);
}

/** Replaces the notes; blank clears them. */
export function setCustomerNotes(
  accessToken: string,
  organisationId: string,
  customerId: string,
  staffNotes: string
): Promise<BookingCustomerNotes> {
  return bookingsSetCustomerNotes({
    client: studioClient(accessToken, organisationId),
    path: { customer_id: customerId },
    body: { staff_notes: staffNotes },
  })
    .unwrap()
    .catch(redactRequest);
}

/** Every saved version of a customer's notes, newest first (at most 50). */
export function getCustomerNoteHistory(
  accessToken: string,
  organisationId: string,
  customerId: string
): Promise<BookingCustomerNoteHistory> {
  return bookingsGetCustomerNoteHistory({
    client: studioClient(accessToken, organisationId),
    path: { customer_id: customerId },
  })
    .unwrap()
    .catch(redactRequest);
}

// --- waitlist for a fully booked day (#2054, gap 8) ---------------------------
// The list is one service on one local day. Its `enabled` is the same switch the
// settings read carries (`BookingSettings.waitlist_enabled`); the Studio page
// reads it from here because it shows the list anyway.

export interface WaitlistPage {
  enabled: boolean;
  entries: BookingWaitlistEntry[];
  /** True when the cap was reached before the last page: more rows exist. */
  truncated: boolean;
}

/**
 * Every entry for one service on one day, open and closed, in join order. The
 * API has no status filter, so the pages are read in turn until one is short.
 */
export async function listWaitlist(
  accessToken: string,
  organisationId: string,
  query: { serviceId: string; wantedOn: string }
): Promise<WaitlistPage> {
  const entries: BookingWaitlistEntry[] = [];
  let enabled = false;
  for (let page = 0; page < WAITLIST_MAX_PAGES; page += 1) {
    const list = await bookingsListWaitlist({
      client: studioClient(accessToken, organisationId),
      query: {
        limit: WAITLIST_PAGE_SIZE,
        offset: page * WAITLIST_PAGE_SIZE,
        service_id: query.serviceId,
        wanted_on: query.wantedOn,
      },
    })
      .unwrap()
      .catch(redactRequest);
    enabled = list.enabled;
    entries.push(...list.entries);
    if (list.entries.length < WAITLIST_PAGE_SIZE) {
      return { enabled, entries, truncated: false };
    }
  }
  return { enabled, entries, truncated: true };
}

/** Staff take one entry off the waitlist (its status becomes `removed`). */
export function removeWaitlistEntry(
  accessToken: string,
  organisationId: string,
  entryId: string
): Promise<void> {
  return bookingsRemoveWaitlistEntry({
    client: studioClient(accessToken, organisationId),
    path: { entry_id: entryId },
  })
    .unwrap()
    .then(() => undefined)
    .catch(redactRequest);
}

/** Switches the business's waitlist on or off (off by default). */
export function setWaitlistEnabled(
  accessToken: string,
  organisationId: string,
  enabled: boolean
): Promise<BookingWaitlistSettings> {
  return bookingsSetWaitlistSettings({
    body: { enabled },
    client: studioClient(accessToken, organisationId),
  })
    .unwrap()
    .catch(redactRequest);
}
