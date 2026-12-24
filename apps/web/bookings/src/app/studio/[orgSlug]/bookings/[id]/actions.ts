"use server";

// Booking actions for owners and admins. Every action re-checks the session
// and re-derives the organisation from the person's own list by slug; the
// browser supplies only the reason and the refund choice. FastAPI still
// enforces role and legal transitions and answers 403 / 409.

import type { BookingStudioDetail } from "@barrelsgd/api-client";
import { manualMethod, ResponseError } from "@barrelsgd/api-client";
import { codeOf } from "@barrelsgd/bookings-web/lib/booking-errors";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";
import type { ActionState } from "@/lib/studio-action-state";
import {
  cancelBooking,
  confirmBooking,
  declineBooking,
  findOrganisation,
  getBooking,
  getBusinessTimezone,
  markCompleted,
  markDepositReceived,
  markNoShow,
  recordManualDeposit,
  recordWipayRefund,
  rescheduleBooking,
  setCustomerNotes,
  undoDepositReceived,
} from "@/lib/studio-api";
import type { StudioFailure } from "@/lib/studio-errors";
import {
  ADMIN_REQUIRED,
  actionFailure,
  detailText,
  studioFailure,
} from "@/lib/studio-errors";
import {
  canManageBookings,
  DEPOSIT_METHODS,
  isDay,
  isTime,
  isUuid,
  parseLocalWhen,
  zonedToUtcIso,
} from "@/lib/studio-view";

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/u;

const reasonSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(1, "Give a reason; the customer sees it in their email.")
    .max(300, "Keep the reason to 300 characters or fewer."),
});

const cancelSchema = reasonSchema.extend({
  // Offered only when there is a deposit left to refund. Absent or "policy":
  // leave refund_deposit out so the business's cancellation cutoff decides.
  refundChoice: z.enum(["policy", "refund", "keep"]).optional(),
});

const rescheduleSchema = z.object({
  date: z.string().refine(isDay, "Choose a date."),
  time: z.string().refine(isTime, "Choose a start time."),
});

function fail(failure: StudioFailure): ActionState {
  return { status: "error", ...failure };
}

function invalid(message: string): ActionState {
  return fail({
    kind: "invalid",
    message,
    nextStep: "Fix it and try again.",
  });
}

type Call = (
  accessToken: string,
  organisationId: string,
  bookingId: string
) => Promise<BookingStudioDetail | null>;

interface RunOptions {
  /** Says something else when the result is not the usual one; null keeps `done`. */
  doneFor?: (detail: BookingStudioDetail) => string | null;
  /** Words the API's refusal; null leaves it to the shared wording. */
  failure?: (error: unknown) => StudioFailure | null;
  /** Added to `done` when the mail went out. */
  mailed?: string;
  /** The customer gets a mail about this. Staff are told when none could go out. */
  mailsCustomer?: boolean;
  warnOnFailedRefund?: boolean;
}

/**
 * Session, organisation and role checks, then one API call. Anything the API
 * refuses becomes a typed result; a signed-out person goes to sign in.
 */
async function run(
  orgSlug: string,
  bookingId: string,
  done: string,
  call: Call,
  options: RunOptions = {}
): Promise<ActionState> {
  const returnTo = `/studio/${orgSlug}/bookings/${bookingId}`;
  if (!(SLUG.test(orgSlug) && isUuid(bookingId))) {
    return fail({
      kind: "not_found",
      message: "We could not find that booking.",
      nextStep: "Go back to the agenda and choose again.",
    });
  }
  const session = await getSession();
  if (!session) {
    redirect(`/signin?${new URLSearchParams({ returnTo })}`);
  }
  let detail: BookingStudioDetail | null;
  try {
    const org = await findOrganisation(session.accessToken, orgSlug);
    if (!org) {
      return fail({
        kind: "not_found",
        message: "We could not find that business.",
        nextStep: "Go back to your businesses and choose again.",
      });
    }
    if (!canManageBookings(org.role)) {
      return fail(ADMIN_REQUIRED);
    }
    detail = await call(session.accessToken, org.id, bookingId);
  } catch (error) {
    const failure = options.failure?.(error) ?? actionFailure(error);
    if (failure.kind === "signed_out") {
      redirect(`/signin?${new URLSearchParams({ returnTo })}`);
    }
    if (failure.kind === "conflict") {
      // The booking moved on: show its real status.
      refresh(orgSlug, bookingId);
    }
    if (!ResponseError.is(error) || error.status >= 500) {
      reportError(error, "studio");
    }
    return fail(failure);
  }
  refresh(orgSlug, bookingId);
  return succeeded(done, detail, options);
}

/** What staff read when it worked, and whether the customer was told. */
function succeeded(
  done: string,
  detail: BookingStudioDetail | null,
  options: RunOptions
): ActionState {
  const unreached =
    options.mailsCustomer === true && detail?.customer.gets_mail === false;
  const added = unreached ? NOT_MAILED : options.mailed;
  const usual = added ? `${done} ${added}` : done;
  if (options.warnOnFailedRefund && detail && refundFailed(detail)) {
    return {
      status: "success",
      warning: true,
      message: `${usual} The deposit refund failed; refund it by hand.`,
    };
  }
  return {
    status: "success",
    ...(unreached ? { warning: true } : {}),
    message: (detail && options.doneFor?.(detail)) || usual,
  };
}

/** Ends the message of an action that mails the customer, when no mail could go out. */
const NOT_MAILED =
  "No mail went to the customer: we have no address in use for them. Tell them yourself.";

/**
 * Accepting a request that is paid afterwards does not confirm it yet: say what
 * happens next and how to back out.
 */
const ACCEPTED_AWAITING_PAYMENT =
  "Request accepted. The customer was emailed to pay; the booking is confirmed when the payment arrives and released if it does not. To take the acceptance back, use Cancel booking.";

/** The same for a customer without an address in use: nobody asked them to pay. */
const ACCEPTED_NOT_MAILED =
  "Request accepted, but the customer was not asked to pay: we have no address in use for them. Tell them how to pay. The booking is confirmed when the payment arrives and released if it does not. To take the acceptance back, use Cancel booking.";

/** Accepted, but no online pay link exists (the provider could not make one). */
const ACCEPTED_NO_PAY_LINK =
  "Accepted, but the online payment link could not be created. Tell the customer how to pay.";

/** Accepted and confirmed, but online payment was off by then: nothing was asked. */
const ACCEPTED_WITHOUT_PAYMENT =
  "Confirmed. Online payment is not on for this business any more, so the customer was not asked to pay. Agree how the deposit is paid, then use Mark deposit received once it is.";

/** What accepting did, when it did not simply confirm the booking. */
function acceptedMessage(detail: BookingStudioDetail): string | null {
  if (detail.accepted_without_payment) {
    return ACCEPTED_WITHOUT_PAYMENT;
  }
  if (detail.status !== "pending_payment") {
    return null;
  }
  if (!detail.deposit_payment_link) {
    return ACCEPTED_NO_PAY_LINK;
  }
  return detail.customer.gets_mail
    ? ACCEPTED_AWAITING_PAYMENT
    : ACCEPTED_NOT_MAILED;
}

/** The two refusals of an accept that staff can act on, in the API's own words. */
const ACCEPT_REFUSALS: readonly { nextStep: string; start: string }[] = [
  {
    start: "This request is already accepted",
    nextStep:
      "The customer still has to pay. To take the acceptance back, use Cancel booking.",
  },
  {
    start: "Too close to the start",
    nextStep: "Cancel the request, or let the customer book a later time.",
  },
  {
    start: "The payment could not be started",
    nextStep:
      "The request is still pending. Press Confirm again; if it keeps failing, cancel the request.",
  },
];

function acceptFailure(error: unknown): StudioFailure | null {
  if (!(ResponseError.is(error) && error.status === 409)) {
    return null;
  }
  const detail = detailText(error.data);
  const known = ACCEPT_REFUSALS.find((item) => detail.startsWith(item.start));
  return known
    ? { kind: "conflict", message: detail, nextStep: known.nextStep }
    : null;
}

/** The API records a failed refund as a timeline note on the cancelled booking. */
function refundFailed(detail: BookingStudioDetail): boolean {
  return detail.events.some((event) =>
    event.note?.toLowerCase().includes("refund failed")
  );
}

/** Every booking detail page, whichever address (id or reference) it is open at. */
const BOOKING_PAGE = "/studio/[orgSlug]/bookings/[id]";

function refresh(orgSlug: string, bookingId: string) {
  // The shell's "waiting to be confirmed" count lives in the business layout.
  revalidatePath(`/studio/${orgSlug}`, "layout");
  revalidatePath(`/studio/${orgSlug}/agenda`);
  revalidatePath(`/studio/${orgSlug}/bookings/${bookingId}`);
  // The page is also open at its short reference address (#1952).
  revalidatePath(BOOKING_PAGE, "page");
}

export async function confirmBookingAction(
  orgSlug: string,
  bookingId: string
): Promise<ActionState> {
  return await run(orgSlug, bookingId, "Booking confirmed.", confirmBooking, {
    doneFor: acceptedMessage,
    failure: acceptFailure,
    mailsCustomer: true,
  });
}

export async function noShowBookingAction(
  orgSlug: string,
  bookingId: string
): Promise<ActionState> {
  return await run(orgSlug, bookingId, "Marked as a no-show.", markNoShow);
}

export async function completeBookingAction(
  orgSlug: string,
  bookingId: string
): Promise<ActionState> {
  return await run(orgSlug, bookingId, "Marked as completed.", markCompleted);
}

/** A move the API refused: a clash is the common case, so say so. */
function rescheduleFailure(error: unknown): StudioFailure | null {
  if (ResponseError.is(error) && error.status === 409) {
    return {
      kind: "conflict",
      message: "That time is not free, or the booking has changed.",
      nextStep:
        "Choose another time. The page has refreshed; check the booking's status.",
    };
  }
  if (ResponseError.is(error) && error.status === 422) {
    return {
      kind: "invalid",
      message: "That time was not accepted. It must be in the future.",
      nextStep: "Choose a later date or time.",
    };
  }
  return null;
}

export async function rescheduleBookingAction(
  orgSlug: string,
  bookingId: string,
  _previous: ActionState,
  formData: FormData
): Promise<ActionState> {
  const parsed = rescheduleSchema.safeParse({
    date: formData.get("date") ?? "",
    time: formData.get("time") ?? "",
  });
  if (!parsed.success) {
    return invalid(parsed.error.issues[0]?.message ?? "Choose a new time.");
  }
  const { date, time } = parsed.data;
  return await run(
    orgSlug,
    bookingId,
    "Booking moved.",
    async (token, org, id) =>
      rescheduleBooking(
        token,
        org,
        id,
        // The wall-clock time is read on the business's own clock, fetched here.
        zonedToUtcIso(date, time, await getBusinessTimezone(token, org))
      ),
    {
      failure: rescheduleFailure,
      mailed: "The customer has been emailed.",
      mailsCustomer: true,
    }
  );
}

export async function declineBookingAction(
  orgSlug: string,
  bookingId: string,
  _previous: ActionState,
  formData: FormData
): Promise<ActionState> {
  const parsed = reasonSchema.safeParse({
    reason: formData.get("reason") ?? "",
  });
  if (!parsed.success) {
    return invalid(parsed.error.issues[0]?.message ?? "Give a reason.");
  }
  const { reason } = parsed.data;
  return await run(
    orgSlug,
    bookingId,
    "Request declined.",
    (token, org, id) => declineBooking(token, org, id, reason),
    { mailsCustomer: true, warnOnFailedRefund: true }
  );
}

export async function cancelBookingAction(
  orgSlug: string,
  bookingId: string,
  _previous: ActionState,
  formData: FormData
): Promise<ActionState> {
  const parsed = cancelSchema.safeParse({
    reason: formData.get("reason") ?? "",
    refundChoice: formData.get("refundChoice") ?? undefined,
  });
  if (!parsed.success) {
    return invalid(parsed.error.issues[0]?.message ?? "Give a reason.");
  }
  const { reason, refundChoice } = parsed.data;
  // Policy (the default) or no choice offered: leave it out so the business's
  // cutoff decides. Only an explicit choice overrides it.
  let refund: boolean | undefined;
  if (refundChoice === "refund") {
    refund = true;
  } else if (refundChoice === "keep") {
    refund = false;
  }
  return await run(
    orgSlug,
    bookingId,
    "Booking cancelled.",
    (token, org, id) =>
      cancelBooking(token, org, id, {
        reason,
        ...(refund === undefined ? {} : { refundDeposit: refund }),
      }),
    { mailsCustomer: true, warnOnFailedRefund: true }
  );
}

// --- recording a deposit taken by hand -----------------------------------------
// Money-adjacent: the amount is never read from the browser. The API takes the
// booking's own deposit; the form supplies only the method, an optional
// reference and an idempotency key.

const depositSchema = z.object({
  method: z.enum(manualMethod, {
    error: "Choose how the deposit was paid.",
  }),
  reference: z
    .string()
    .trim()
    .max(200, "Keep the reference to 200 characters or fewer."),
  idempotencyKey: z.string().refine(isUuid, "Reload the page and try again."),
});

const IDEMPOTENCY_409 = /idempotency|still being processed/iu;
const IN_PROGRESS_409 = /still being processed/iu;
const ENTITLEMENT_403 = /entitle/iu;

const DEPOSIT_409: { match: RegExp; message: string; nextStep: string }[] = [
  {
    match: /different request/iu,
    message: "That save is out of step with an earlier attempt.",
    nextStep: "Press Record deposit again.",
  },
  {
    match: /no deposit/iu,
    message: "This booking has no deposit to record.",
    nextStep: "Check the booking's price and deposit.",
  },
  {
    match: /closed booking/iu,
    message: "This booking is closed, so it cannot take a deposit.",
    nextStep: "Check the booking's status.",
  },
  {
    match: /already been paid/iu,
    message: "The deposit has already been paid.",
    nextStep: "The page has refreshed; it shows the payment.",
  },
  {
    match: /failed or expired/iu,
    message: "The customer's card payment failed or expired.",
    nextStep:
      "It cannot be recorded by hand. The customer needs to book again.",
  },
  {
    match: /paid online|expire or fail/iu,
    message: "The customer's card payment is still open.",
    nextStep:
      "Wait for it to expire or fail (up to 2 hours), then record the deposit by hand.",
  },
];

function depositFailure(error: unknown): StudioFailure {
  if (ResponseError.is(error)) {
    const text = detailText(error.data);
    if (error.status === 403 && ENTITLEMENT_403.test(text)) {
      return {
        kind: "forbidden",
        message: "This business isn't set up for this feature.",
        nextStep: "Ask Barrels support.",
      };
    }
    if (error.status === 409) {
      if (IN_PROGRESS_409.test(text)) {
        // "unavailable" keeps the key, so the retry replays the first result.
        return {
          kind: "unavailable",
          message: "The earlier attempt is still being processed.",
          nextStep: "Wait a moment, then press Record deposit again.",
        };
      }
      const known = DEPOSIT_409.find((item) => item.match.test(text));
      if (known) {
        return {
          kind: "conflict",
          message: known.message,
          nextStep: known.nextStep,
        };
      }
      return {
        kind: "conflict",
        message: "The deposit could not be recorded by hand.",
        nextStep:
          "Check the booking's deposit and contact support if it keeps happening.",
      };
    }
    if (error.status === 400 || error.status === 422) {
      return {
        kind: "invalid",
        message: "The deposit was not accepted.",
        nextStep: "Check the method and reference, then try again.",
      };
    }
  }
  return actionFailure(error);
}

export async function recordDepositAction(
  orgSlug: string,
  bookingId: string,
  _previous: ActionState,
  formData: FormData
): Promise<ActionState> {
  const returnTo = `/studio/${orgSlug}/bookings/${bookingId}`;
  if (!(SLUG.test(orgSlug) && isUuid(bookingId))) {
    return fail({
      kind: "not_found",
      message: "We could not find that booking.",
      nextStep: "Go back to the agenda and choose again.",
    });
  }
  const session = await getSession();
  if (!session) {
    redirect(`/signin?${new URLSearchParams({ returnTo })}`);
  }
  const text = (name: string) => {
    const value = formData.get(name);
    return typeof value === "string" ? value : "";
  };
  const parsed = depositSchema.safeParse({
    method: text("method"),
    reference: text("reference"),
    idempotencyKey: text("idempotencyKey"),
  });
  if (!parsed.success) {
    return invalid(parsed.error.issues[0]?.message ?? "Check the form.");
  }
  const input = parsed.data;
  try {
    const org = await findOrganisation(session.accessToken, orgSlug);
    if (!org) {
      return fail({
        kind: "not_found",
        message: "We could not find that business.",
        nextStep: "Go back to your businesses and choose again.",
      });
    }
    if (!canManageBookings(org.role)) {
      return fail(ADMIN_REQUIRED);
    }
    await recordManualDeposit(
      session.accessToken,
      org.id,
      bookingId,
      input.idempotencyKey,
      { method: input.method, reference: input.reference }
    );
  } catch (error) {
    const failure = depositFailure(error);
    if (failure.kind === "signed_out") {
      redirect(`/signin?${new URLSearchParams({ returnTo })}`);
    }
    if (
      failure.kind === "conflict" &&
      !(ResponseError.is(error) && IDEMPOTENCY_409.test(detailText(error.data)))
    ) {
      refresh(orgSlug, bookingId);
    }
    if (!ResponseError.is(error) || error.status >= 500) {
      reportError(error, "studio");
    }
    return fail(failure);
  }
  refresh(orgSlug, bookingId);
  return { status: "success", message: "Deposit recorded." };
}

// --- a deposit paid to the business, marked received (#1869) ---------------------
// No money moves through Barrels: the form says how and when it arrived. The
// amount is the booking's own and is never read from the browser.

const depositReceivedSchema = z.object({
  method: z.enum(DEPOSIT_METHODS, {
    error: "Choose how the deposit was paid.",
  }),
  reference: z
    .string()
    .trim()
    .max(100, "Keep the reference to 100 characters or fewer."),
  // A datetime-local value on the business's clock, or empty for now.
  receivedAt: z.string(),
});

const DEPOSIT_RECEIVED_FAILURE: Record<string, StudioFailure> = {
  NO_BUSINESS_DEPOSIT: {
    kind: "conflict",
    message: "This booking has no deposit paid to the business.",
    nextStep: "Check the booking's price and deposit settings.",
  },
  BOOKING_NOT_OPEN: {
    kind: "conflict",
    message:
      "This booking is cancelled, declined or marked no-show, so its deposit cannot be marked received.",
    nextStep: "The page has refreshed; check the booking's status.",
  },
  DEPOSIT_ALREADY_RECEIVED: {
    kind: "conflict",
    message: "This deposit is already marked received.",
    nextStep: "The page has refreshed and shows when it arrived.",
  },
  DEPOSIT_NOT_RECEIVED: {
    kind: "conflict",
    message:
      "This deposit is not marked received, so there is nothing to undo.",
    nextStep: "The page has refreshed and shows the deposit as due.",
  },
  DEPOSIT_RECEIVED_IN_FUTURE: {
    kind: "invalid",
    message: "The time the deposit arrived cannot be in the future.",
    nextStep: "Choose an earlier time, or leave it empty to use now.",
  },
};

/** The API's stable `code` for a deposit refusal; anything else falls back to the shared wording. */
function depositReceivedFailure(error: unknown): StudioFailure | null {
  const code = ResponseError.is(error) ? codeOf(error.data) : undefined;
  return code ? (DEPOSIT_RECEIVED_FAILURE[code] ?? null) : null;
}

export async function markDepositReceivedAction(
  orgSlug: string,
  bookingId: string,
  _previous: ActionState,
  formData: FormData
): Promise<ActionState> {
  const text = (name: string) => {
    const value = formData.get(name);
    return typeof value === "string" ? value : "";
  };
  const parsed = depositReceivedSchema.safeParse({
    method: text("method"),
    reference: text("reference"),
    receivedAt: text("receivedAt"),
  });
  if (!parsed.success) {
    return invalid(parsed.error.issues[0]?.message ?? "Check the form.");
  }
  const { method, reference, receivedAt } = parsed.data;
  const when = receivedAt === "" ? null : parseLocalWhen(receivedAt);
  if (receivedAt !== "" && !when) {
    return invalid("Choose a valid time, or leave it empty to use now.");
  }
  return await run(
    orgSlug,
    bookingId,
    "Deposit received.",
    async (token, org, id) =>
      markDepositReceived(token, org, id, {
        method,
        ...(reference ? { reference } : {}),
        // The wall-clock time is read on the business's own clock.
        ...(when
          ? {
              receivedAt: zonedToUtcIso(
                when.day,
                when.time,
                await getBusinessTimezone(token, org)
              ),
            }
          : {}),
      }),
    { failure: depositReceivedFailure }
  );
}

const wipayRefundSchema = z.object({
  amount: z
    .string()
    .trim()
    .regex(
      /^\d+(\.\d{1,2})?$/u,
      "Enter the amount in dollars and cents, such as 53.00."
    ),
  wipayReference: z
    .string()
    .trim()
    .min(1, "Enter the refund's reference from the WiPay dashboard.")
    .max(64, "Keep the WiPay reference to 64 characters or fewer.")
    .regex(
      /^[A-Za-z0-9._-]+$/u,
      "The WiPay reference has letters, digits, dots, hyphens and underscores only."
    ),
  refundedOn: z.string().refine(isDay, "Choose the day the refund was made."),
  reason: z
    .string()
    .trim()
    .min(3, "Give the reason, at least 3 characters.")
    .max(500, "Keep the reason to 500 characters or fewer."),
});

/** Dollars and cents as minor units: "53.5" is 5350, "53" is 5300. */
function toMinorUnits(amount: string): number {
  const [whole = "0", cents = ""] = amount.split(".");
  return Number(whole) * 100 + Number(cents.padEnd(2, "0"));
}

/**
 * The API's refusals for a WiPay refund, in the words staff need. The shared mapper says
 * "This booking has already changed" for every 409, which is wrong here, so each refusal
 * is told by the API's detail. Anything else falls back to the shared wording.
 */
function wipayRefundFailure(error: unknown): StudioFailure | null {
  if (!ResponseError.is(error)) {
    return null;
  }
  const detail = detailText(error.data);
  if (error.status === 409) {
    if (detail.includes("another amount or day")) {
      return {
        kind: "conflict",
        message:
          "That WiPay reference is already recorded with another amount or day.",
        nextStep:
          "Check the amount and the day in the WiPay dashboard, then record it again or leave it.",
      };
    }
    if (detail.includes("already recorded on another payment")) {
      return {
        kind: "conflict",
        message:
          "That WiPay reference is already recorded on another payment of this business.",
        nextStep:
          "Check the reference in the WiPay dashboard; each refund needs its own reference.",
      };
    }
    if (detail.includes("Only a WiPay payment")) {
      return {
        kind: "invalid",
        message: "Only a WiPay payment has its refund recorded here.",
        nextStep: "Refund this payment through its own refund route.",
      };
    }
    return null;
  }
  if (error.status === 422) {
    if (detail.includes("cannot be in the future")) {
      return {
        kind: "invalid",
        message: "The day the refund was made cannot be in the future.",
        nextStep: "Choose the day the refund was actually made.",
      };
    }
    if (detail.includes("can still be refunded")) {
      return {
        kind: "invalid",
        message:
          "That amount is more than what is left to refund on this payment.",
        nextStep:
          "Enter a smaller amount. The Studio shows what is still refundable.",
      };
    }
  }
  return null;
}

/**
 * Records a refund the business made in its WiPay dashboard (WiPay has no refund
 * API). The amount is typed in dollars and cents and sent in minor units; the API
 * refuses an amount above what is left of the capture, and a reference that was
 * already recorded with another amount or day.
 */
export async function recordWipayRefundAction(
  orgSlug: string,
  bookingId: string,
  intentId: string,
  _previous: ActionState,
  formData: FormData
): Promise<ActionState> {
  const text = (name: string) => {
    const value = formData.get(name);
    return typeof value === "string" ? value : "";
  };
  const parsed = wipayRefundSchema.safeParse({
    amount: text("amount"),
    wipayReference: text("wipayReference"),
    refundedOn: text("refundedOn"),
    reason: text("reason"),
  });
  if (!parsed.success) {
    return invalid(parsed.error.issues[0]?.message ?? "Check the form.");
  }
  const amountMinor = toMinorUnits(parsed.data.amount);
  if (amountMinor <= 0) {
    return invalid("The amount refunded must be more than zero.");
  }
  return await run(
    orgSlug,
    bookingId,
    "WiPay refund recorded.",
    async (token, org, id) => {
      await recordWipayRefund(token, org, intentId, {
        amountMinor,
        wipayReference: parsed.data.wipayReference,
        refundedOn: parsed.data.refundedOn,
        reason: parsed.data.reason,
      });
      return await getBooking(token, org, id);
    },
    { failure: wipayRefundFailure }
  );
}

export async function undoDepositReceivedAction(
  orgSlug: string,
  bookingId: string,
  _previous: ActionState
): Promise<ActionState> {
  return await run(
    orgSlug,
    bookingId,
    "Deposit receipt undone. The deposit is due again.",
    undoDepositReceived,
    { failure: depositReceivedFailure }
  );
}

/** Longest note the API accepts (`STAFF_NOTES_MAX`). */
const NOTES_MAX = 2000;

/** What a refused notes save says. A fault keeps the typed text (the form keeps it). */
function notesFailure(error: unknown): StudioFailure {
  if (!ResponseError.is(error) || error.status >= 500) {
    return {
      kind: "unavailable",
      message: "We could not save the notes.",
      nextStep: "Try again in a moment; what you typed is kept.",
    };
  }
  if (error.status === 404) {
    return {
      kind: "not_found",
      message: "This customer is no longer on your list.",
      nextStep: "Reload the page.",
    };
  }
  if (error.status === 409) {
    return {
      kind: "conflict",
      message: "This customer's details were erased.",
      nextStep: "No notes can be kept about them.",
    };
  }
  if (error.status === 422) {
    return {
      kind: "invalid",
      message: "Those notes were not accepted.",
      nextStep: `Keep them to ${NOTES_MAX} characters, then save again.`,
    };
  }
  return studioFailure(error);
}

/**
 * Saves the business's private notes about the booking's customer (#2054). Any
 * signed-in member may: a stylist records a formula. The text is never logged or
 * reported; a refusal names no content.
 */
export async function saveCustomerNotesAction(
  orgSlug: string,
  bookingId: string,
  customerId: string,
  _previous: ActionState,
  formData: FormData
): Promise<ActionState> {
  const returnTo = `/studio/${orgSlug}/bookings/${bookingId}`;
  if (!(SLUG.test(orgSlug) && isUuid(bookingId) && isUuid(customerId))) {
    return fail({
      kind: "not_found",
      message: "We could not find that customer.",
      nextStep: "Go back to the agenda and choose again.",
    });
  }
  const raw = formData.get("staffNotes");
  // Browsers send textarea line breaks as CRLF; the API counts each as one.
  const notes = (typeof raw === "string" ? raw : "").replace(/\r\n?/gu, "\n");
  if (notes.length > NOTES_MAX) {
    return invalid(`Keep the notes to ${NOTES_MAX} characters or fewer.`);
  }
  const session = await getSession();
  if (!session) {
    redirect(`/signin?${new URLSearchParams({ returnTo })}`);
  }
  try {
    const org = await findOrganisation(session.accessToken, orgSlug);
    if (!org) {
      return fail({
        kind: "not_found",
        message: "We could not find that business.",
        nextStep: "Go back to your businesses and choose again.",
      });
    }
    await setCustomerNotes(session.accessToken, org.id, customerId, notes);
  } catch (error) {
    if (!ResponseError.is(error) || error.status >= 500) {
      reportError(error, "studio-customer-notes");
    }
    const failure = notesFailure(error);
    if (failure.kind === "signed_out") {
      redirect(`/signin?${new URLSearchParams({ returnTo })}`);
    }
    return fail(failure);
  }
  revalidatePath(returnTo);
  revalidatePath(BOOKING_PAGE, "page");
  return { status: "success", message: "Notes saved." };
}
