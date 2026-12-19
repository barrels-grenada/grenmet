"use server";

import {
  bookingEmailCodeConfirmSchema,
  bookingEmailCodeRequestSchema,
  bookingPublicCreateSchema,
  bookingWaitlistCodeConfirmSchema,
  bookingWaitlistCodeRequestSchema,
  bookingWaitlistJoinSchema,
} from "@barrelsgd/api-client";
import type {
  Failure,
  Outcome,
} from "@barrelsgd/bookings-web/lib/booking-errors";
import type {
  Booked,
  BookingInput,
  EmailCodeConfirmInput,
  EmailCodeRequestInput,
  EmailCodeSent,
  EmailProof,
  SlotList,
} from "@barrelsgd/bookings-web/lib/booking-types";
import type {
  WaitlistCodeConfirmInput,
  WaitlistCodeRequestInput,
  WaitlistCodeSent,
  WaitlistJoined,
  WaitlistJoinInput,
  WaitlistOutcome,
  WaitlistProof,
} from "@barrelsgd/bookings-web/lib/waitlist";
import { waitlistFailure } from "@barrelsgd/bookings-web/lib/waitlist";
import {
  confirmEmailCode as confirmCode,
  confirmWaitlistCode as confirmWaitlistCodeApi,
  createBooking,
  getAvailability,
  joinWaitlist as joinWaitlistApi,
  requestEmailCode as requestCode,
  requestWaitlistCode as requestWaitlistCodeApi,
} from "@/lib/booking-api";
import { failureFrom } from "@/lib/booking-errors";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";
import { isBusinessSlug } from "@/lib/slug";
import { waitlistFailureFrom } from "@/lib/waitlist-errors";

// Server Actions are the only door from the browser to the API: the API
// address never leaves the server, and the generated client does the calling.
// The page binds the business slug as the first argument (`action.bind(null,
// slug)`), so the browser calls the shape the booking package expects. The slug
// is still untrusted input (a client can call the action with any value) and
// is checked here.

const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const MAX_ADD_ONS = 5;
const KEY = /^[A-Za-z0-9-]{16,100}$/u;

const invalid: Failure = {
  ok: false,
  code: "invalid",
  message:
    "Some details were not accepted. Please check the form and try again.",
};

const unknownBusiness: Failure = {
  ok: false,
  code: "not_found",
  message: "Online booking is not available for this business right now.",
};

// A signed-in account is sent as a bearer so the API can vouch for its verified
// email. A sign-in fault must not stop a visitor booking: carry on as a visitor.
async function accessTokenIfSignedIn(): Promise<string | undefined> {
  try {
    return (await getSession())?.accessToken;
  } catch (error) {
    reportError(error, "bookings-public-session");
    return undefined;
  }
}

// Server Action arguments come from the browser and are not guaranteed to
// match their TypeScript types: never call a string method on them unchecked.
function trimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** The add-on ids a browser sent: none, or up to five uuids; else null. */
function addOnList(value: unknown): string[] | null {
  if (value === undefined) {
    return [];
  }
  if (
    !Array.isArray(value) ||
    value.length > MAX_ADD_ONS ||
    !value.every((id) => typeof id === "string" && UUID.test(id))
  ) {
    return null;
  }
  return value;
}

export async function loadSlots(
  slug: string,
  serviceId: string,
  firstDay: string,
  addOnIds?: readonly string[]
): Promise<Outcome<SlotList>> {
  if (!isBusinessSlug(slug)) {
    return unknownBusiness;
  }
  if (!(UUID.test(serviceId) && DAY.test(firstDay))) {
    return invalid;
  }
  // Arguments come from the browser: anything but a short list of ids is refused.
  const addOns = addOnList(addOnIds);
  if (addOns === null) {
    return invalid;
  }
  try {
    const result = await getAvailability(
      slug,
      serviceId,
      firstDay,
      undefined,
      addOns
    );
    return {
      ok: true,
      data: {
        timezone: result.timezone,
        dueAtBookingMinor: result.due_at_booking_minor,
        emailCodeRequired: result.email_code_required,
        slots: result.slots.map(({ starts_at, ends_at }) => ({
          starts_at,
          ends_at,
        })),
      },
    };
  } catch (error) {
    return failureFrom(error, "read");
  }
}

type CreateBody = Parameters<typeof createBooking>[1];

/** The create request: required fields always, optional ones only when set. */
function createBody(
  data: ReturnType<typeof bookingPublicCreateSchema.parse>
): CreateBody {
  return {
    service_id: data.service_id,
    starts_at: data.starts_at,
    customer_name: data.customer_name,
    customer_email: data.customer_email,
    marketing_consent: data.marketing_consent,
    ...(data.rebook_reminder ? { rebook_reminder: true } : {}),
    ...(data.add_on_ids?.length ? { add_on_ids: data.add_on_ids } : {}),
    ...(data.customer_phone ? { customer_phone: data.customer_phone } : {}),
    ...(data.notes ? { notes: data.notes } : {}),
    ...(data.turnstile_token ? { turnstile_token: data.turnstile_token } : {}),
    ...(data.website ? { website: data.website } : {}),
    ...(data.email_proof ? { email_proof: data.email_proof } : {}),
  };
}

export async function submitBooking(
  slug: string,
  input: BookingInput
): Promise<Outcome<Booked>> {
  if (!isBusinessSlug(slug)) {
    return unknownBusiness;
  }
  if (typeof input !== "object" || input === null) {
    return invalid;
  }
  const phone = trimmed(input.phone);
  const notes = trimmed(input.notes);
  const website = trimmed(input.website);
  const turnstile = trimmed(input.turnstileToken);
  const addOns = addOnList(input.addOnIds);
  if (addOns === null) {
    return invalid;
  }
  const body = bookingPublicCreateSchema.safeParse({
    service_id: input.serviceId,
    ...(addOns.length > 0 ? { add_on_ids: addOns } : {}),
    starts_at: input.startsAt,
    customer_name: trimmed(input.name),
    customer_email: trimmed(input.email),
    marketing_consent: input.marketingConsent,
    ...(input.rebookReminder === true ? { rebook_reminder: true } : {}),
    ...(phone ? { customer_phone: phone } : {}),
    ...(notes ? { notes } : {}),
    ...(turnstile ? { turnstile_token: turnstile } : {}),
    // The honeypot goes through untouched: a filled one is dropped by the API.
    ...(website ? { website } : {}),
    ...(input.emailProof ? { email_proof: input.emailProof } : {}),
  });
  if (!(body.success && KEY.test(input.idempotencyKey))) {
    return invalid;
  }
  try {
    const receipt = await createBooking(
      slug,
      createBody(body.data),
      input.idempotencyKey,
      await accessTokenIfSignedIn()
    );
    return {
      ok: true,
      data: { booking: receipt.booking, manageToken: receipt.manage_token },
    };
  } catch (error) {
    return failureFrom(error, "create");
  }
}

export async function requestEmailCode(
  slug: string,
  input: EmailCodeRequestInput
): Promise<Outcome<EmailCodeSent>> {
  if (!isBusinessSlug(slug)) {
    return unknownBusiness;
  }
  if (typeof input !== "object" || input === null) {
    return invalid;
  }
  const turnstile = trimmed(input.turnstileToken);
  const addOns = addOnList(input.addOnIds);
  if (addOns === null) {
    return invalid;
  }
  const body = bookingEmailCodeRequestSchema.safeParse({
    ...(addOns.length > 0 ? { add_on_ids: addOns } : {}),
    service_id: input.serviceId,
    starts_at: input.startsAt,
    customer_email: trimmed(input.email),
    ...(turnstile ? { turnstile_token: turnstile } : {}),
  });
  if (!body.success) {
    return invalid;
  }
  try {
    const sent = await requestCode(
      slug,
      {
        service_id: body.data.service_id,
        starts_at: body.data.starts_at,
        customer_email: body.data.customer_email,
        ...(body.data.add_on_ids?.length
          ? { add_on_ids: body.data.add_on_ids }
          : {}),
        ...(body.data.turnstile_token
          ? { turnstile_token: body.data.turnstile_token }
          : {}),
      },
      await accessTokenIfSignedIn()
    );
    return {
      ok: true,
      data: {
        required: sent.required,
        expiresInSeconds: sent.expires_in_seconds ?? 0,
      },
    };
  } catch (error) {
    return failureFrom(error, "email-code");
  }
}

export async function confirmEmailCode(
  slug: string,
  input: EmailCodeConfirmInput
): Promise<Outcome<EmailProof>> {
  if (!isBusinessSlug(slug)) {
    return unknownBusiness;
  }
  if (typeof input !== "object" || input === null) {
    return invalid;
  }
  const body = bookingEmailCodeConfirmSchema.safeParse({
    service_id: input.serviceId,
    starts_at: input.startsAt,
    customer_email: trimmed(input.email),
    code: trimmed(input.code),
  });
  if (!body.success) {
    return invalid;
  }
  try {
    const proof = await confirmCode(slug, body.data);
    return {
      ok: true,
      data: { proof: proof.proof, expiresInSeconds: proof.expires_in_seconds },
    };
  } catch (error) {
    return failureFrom(error, "email-confirm");
  }
}

// The waitlist (#2054, gap 8): the same door, the same checks. The day is the
// local date the visitor wants (`wanted_on`); the proof is the emailed code's.

const unknownWaitlistBusiness = waitlistFailure("not_found");
const invalidWaitlist = waitlistFailure("invalid");

export async function requestWaitlistCode(
  slug: string,
  input: WaitlistCodeRequestInput
): Promise<WaitlistOutcome<WaitlistCodeSent>> {
  if (!isBusinessSlug(slug)) {
    return unknownWaitlistBusiness;
  }
  if (typeof input !== "object" || input === null) {
    return invalidWaitlist;
  }
  const turnstile = trimmed(input.turnstileToken);
  const body = bookingWaitlistCodeRequestSchema.safeParse({
    service_id: input.serviceId,
    wanted_on: input.day,
    customer_email: trimmed(input.email),
    ...(turnstile ? { turnstile_token: turnstile } : {}),
  });
  if (!body.success) {
    return invalidWaitlist;
  }
  try {
    const sent = await requestWaitlistCodeApi(
      slug,
      {
        service_id: body.data.service_id,
        wanted_on: body.data.wanted_on,
        customer_email: body.data.customer_email,
        ...(body.data.turnstile_token
          ? { turnstile_token: body.data.turnstile_token }
          : {}),
      },
      await accessTokenIfSignedIn()
    );
    return {
      ok: true,
      data: {
        required: sent.required,
        expiresInSeconds: sent.expires_in_seconds ?? 0,
      },
    };
  } catch (error) {
    return waitlistFailureFrom(error, "code-request");
  }
}

export async function confirmWaitlistCode(
  slug: string,
  input: WaitlistCodeConfirmInput
): Promise<WaitlistOutcome<WaitlistProof>> {
  if (!isBusinessSlug(slug)) {
    return unknownWaitlistBusiness;
  }
  if (typeof input !== "object" || input === null) {
    return invalidWaitlist;
  }
  const body = bookingWaitlistCodeConfirmSchema.safeParse({
    service_id: input.serviceId,
    wanted_on: input.day,
    customer_email: trimmed(input.email),
    code: trimmed(input.code),
  });
  if (!body.success) {
    return invalidWaitlist;
  }
  try {
    const proof = await confirmWaitlistCodeApi(slug, {
      service_id: body.data.service_id,
      wanted_on: body.data.wanted_on,
      customer_email: body.data.customer_email,
      code: body.data.code,
    });
    return {
      ok: true,
      data: { proof: proof.proof, expiresInSeconds: proof.expires_in_seconds },
    };
  } catch (error) {
    return waitlistFailureFrom(error, "code-confirm");
  }
}

export async function joinWaitlist(
  slug: string,
  input: WaitlistJoinInput
): Promise<WaitlistOutcome<WaitlistJoined>> {
  if (!isBusinessSlug(slug)) {
    return unknownWaitlistBusiness;
  }
  if (typeof input !== "object" || input === null) {
    return invalidWaitlist;
  }
  const phone = trimmed(input.customerPhone ?? "");
  const proof = trimmed(input.emailProof ?? "");
  const turnstile = trimmed(input.turnstileToken);
  const website = trimmed(input.website);
  const body = bookingWaitlistJoinSchema.safeParse({
    service_id: input.serviceId,
    wanted_on: input.day,
    window: input.window,
    provider_id: input.providerId || null,
    customer_name: trimmed(input.customerName),
    customer_email: trimmed(input.customerEmail),
    customer_phone: phone || null,
    ...(proof ? { email_proof: proof } : {}),
    ...(turnstile ? { turnstile_token: turnstile } : {}),
    // The honeypot goes through untouched: a filled one is dropped by the API.
    ...(website ? { website } : {}),
  });
  if (!body.success) {
    return invalidWaitlist;
  }
  try {
    const receipt = await joinWaitlistApi(
      slug,
      {
        service_id: body.data.service_id,
        wanted_on: body.data.wanted_on,
        window: body.data.window,
        provider_id: body.data.provider_id ?? null,
        customer_name: body.data.customer_name,
        customer_email: body.data.customer_email,
        customer_phone: body.data.customer_phone ?? null,
        ...(body.data.email_proof
          ? { email_proof: body.data.email_proof }
          : {}),
        ...(body.data.turnstile_token
          ? { turnstile_token: body.data.turnstile_token }
          : {}),
        ...(body.data.website ? { website: body.data.website } : {}),
      },
      await accessTokenIfSignedIn()
    );
    return { ok: true, data: { day: receipt.wanted_on } };
  } catch (error) {
    return waitlistFailureFrom(error, "join");
  }
}
