// Maps booking API failures to customer wording. The host app turns its own
// transport errors into a status and detail (see failureFrom in the app), so
// this module stays free of the generated client at runtime.

export type FailureCode =
  | "slot_taken"
  | "cutoff"
  | "conflict"
  | "not_found"
  | "verification"
  | "rate_limited"
  | "invalid"
  | "unavailable"
  // Add-ons were switched off or removed while the customer was booking (422).
  | "add_ons_unavailable"
  // The emailed-code step before a deposit booking (#471, #495).
  | "email_unverified"
  | "code_rejected"
  | "code_locked"
  | "code_limited"
  | "code_unavailable"
  | "code_send_failed"
  // The business is paused (409 BUSINESS_PAUSED): no new online bookings.
  | "paused";

export interface Failure {
  code: FailureCode;
  message: string;
  ok: false;
}

export interface Success<T> {
  data: T;
  ok: true;
}

export type Outcome<T> = Success<T> | Failure;

export type BookingAction =
  | "read"
  | "create"
  | "cancel"
  | "reschedule"
  | "email-code"
  | "email-confirm";

/** Text of the API's 409 for a slot another customer took (bookings/public.py). */
const SLOT_TAKEN_MARK = "no longer available";
/** Text of the API's 409 inside the cancellation cutoff. */
const CUTOFF_MARK = "hours before they start";
/** The stable code the API puts first in the 403 for a deposit with no proof. */
const EMAIL_UNVERIFIED_MARK = "email_verification_required";

/** The stable `code` the API puts on the 409 while a business is paused. */
export const BUSINESS_PAUSED_CODE = "BUSINESS_PAUSED";

/** Said when a business is not taking online bookings (the API's own sentence, plus where to go). */
export const PAUSED_MESSAGE =
  "This business is not taking online bookings right now. Please contact the business.";

/** How a message sends people to the business; the links follow it on screen. */
const CONTACT_PHRASE = "contact the business";
/** Our own wording and the API's cutoff text ("Please contact the studio."). */
const TELLS_TO_CONTACT = /contact the (business|studio)/iu;

/**
 * True when a message tells people to contact the business, so the page can
 * show the business's contact links under it.
 */
export function tellsToContact(message: string | null | undefined): boolean {
  return message ? TELLS_TO_CONTACT.test(message) : false;
}

function failure(code: FailureCode, message: string): Failure {
  return { ok: false, code, message };
}

/** The API's `{ "detail": "..." }` text, when it sent one. */
export function detailOf(data: unknown): string | undefined {
  if (typeof data === "object" && data !== null && "detail" in data) {
    const { detail } = data;
    return typeof detail === "string" ? detail : undefined;
  }
  return undefined;
}

/** The API's `{ "code": "..." }` marker, when it sent one. */
export function codeOf(data: unknown): string | undefined {
  if (typeof data === "object" && data !== null && "code" in data) {
    const { code } = data;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

/**
 * The emailed-code calls. Wrong and expired codes share one answer (400) so
 * the wording covers both; 429 on confirm is the 15-minute lock, on request it
 * is the send limit. Nothing here blames the visitor for a mail fault.
 */
function classifyEmailCode(
  status: number,
  action: "email-code" | "email-confirm",
  code: string | undefined
): Failure {
  const paused = pausedRefusal(status, code);
  if (paused) {
    return paused;
  }
  if (status === 404) {
    return failure(
      "not_found",
      "Online booking is not available for this business right now."
    );
  }
  if (status === 422) {
    return failure(
      "invalid",
      "Please check the email address and the code, then try again."
    );
  }
  if (status === 503) {
    return failure(
      "code_unavailable",
      "Email verification is unavailable right now. Nothing has been booked or charged. Please try again in a minute."
    );
  }
  if (action === "email-confirm") {
    if (status === 400) {
      return failure(
        "code_rejected",
        "That code isn't right, or it has expired. Check the latest email we sent, or ask for a new code."
      );
    }
    if (status === 429) {
      return failure(
        "code_locked",
        "Too many wrong codes. For your security this email is locked for about 15 minutes. Please try again after that, or use a different email address."
      );
    }
    return failure(
      "code_unavailable",
      "We couldn't check that code just now. Please try again in a minute."
    );
  }
  if (status === 429) {
    return failure(
      "code_limited",
      "We can't send another code just yet. Please wait a few minutes (up to an hour if you've asked several times) and try again. A code we already sent may be in your spam folder."
    );
  }
  if (status === 400) {
    return failure(
      "verification",
      "We couldn't verify the request. Please try again."
    );
  }
  return failure(
    "code_send_failed",
    `We couldn't send the email. This may be a problem on our side, not yours. Please try again shortly, or ${CONTACT_PHRASE}.`
  );
}

/** The 403 for a deposit booking sent without a valid emailed-code proof. */
function emailUnverified(
  status: number,
  detail: string | undefined,
  action: BookingAction
): Failure | null {
  if (
    status === 403 &&
    action === "create" &&
    detail?.includes(EMAIL_UNVERIFIED_MARK)
  ) {
    // Not a failure to show as one: the flow turns this into the neutral ask
    // above the book button (issue #1951, item 4). The wording is kept for any
    // other caller that only has the message.
    return failure(
      "email_unverified",
      "Confirming your email is the next step. Press Email me a verification code and type in the code we send you."
    );
  }
  return null;
}

/** Said when add-ons were refused or cannot be used with the chosen service. */
export const ADD_ONS_GONE_MESSAGE =
  "Add-ons are not available for this booking any more, so we removed them. Check the total, pick a time again, then book.";

/** Said when times could not be loaded with the ticked add-ons (404 or bad request). */
export const ADD_ONS_TIMES_MESSAGE =
  "We couldn't load times with those add-ons, so we removed them. Pick a time again, then book.";

/** The API's 422 sentences about add-ons (switched off, gone, not offered here). */
const ADD_ON_REFUSAL =
  /does not offer add-ons|add-ons is not available|is not offered with this service/iu;

function addOnRefusal(
  status: number,
  detail: string | undefined
): Failure | null {
  if (status !== 422 || detail === undefined || !ADD_ON_REFUSAL.test(detail)) {
    return null;
  }
  return failure("add_ons_unavailable", ADD_ONS_GONE_MESSAGE);
}

/**
 * A paused business refuses availability, email-code and create alike. The
 * stable code wins over any wording, so the page can swap the form for a notice.
 */
function pausedRefusal(
  status: number,
  code: string | undefined
): Failure | null {
  return status === 409 && code === BUSINESS_PAUSED_CODE
    ? failure("paused", PAUSED_MESSAGE)
    : null;
}

/** The refusals that need no further reading of the status: paused, no proof, add-ons gone. */
function earlyRefusal(
  status: number,
  detail: string | undefined,
  action: BookingAction,
  code: string | undefined
): Failure | null {
  return (
    pausedRefusal(status, code) ??
    emailUnverified(status, detail, action) ??
    addOnRefusal(status, detail)
  );
}

function classifyConflict(
  detail: string | undefined,
  action: BookingAction
): Failure {
  if (detail?.includes(SLOT_TAKEN_MARK)) {
    return failure(
      "slot_taken",
      "That time has just been taken. Please choose another."
    );
  }
  if (detail?.includes(CUTOFF_MARK)) {
    return failure("cutoff", detail);
  }
  // The API's own refusal that sends people to the business (for example
  // the limit on open bookings per email) is shown as written, so the
  // business's contact links appear under it.
  if (action === "create" && detail && tellsToContact(detail)) {
    return failure("conflict", detail);
  }
  if (action === "create") {
    return failure(
      "conflict",
      "This request no longer matches your earlier attempt. Please reload the page and try again."
    );
  }
  return failure(
    "conflict",
    detail ??
      `This booking can no longer be changed online. Please ${CONTACT_PHRASE}.`
  );
}

/**
 * Maps an API status to a message a customer can act on. A message that sends
 * people to the business says so in words (`tellsToContact`); the component
 * then shows the business's own contact links under it.
 */
export function classifyFailure(
  status: number,
  detail: string | undefined,
  action: BookingAction,
  code?: string
): Failure {
  if (action === "email-code" || action === "email-confirm") {
    return classifyEmailCode(status, action, code);
  }
  const early = earlyRefusal(status, detail, action, code);
  if (early) {
    return early;
  }
  if (status === 409) {
    return classifyConflict(detail, action);
  }
  if (status === 404) {
    return failure(
      "not_found",
      action === "create" || action === "read"
        ? "We couldn't find that. The link may have expired, or online booking is not available right now."
        : `We couldn't find this booking. The link may have expired. To change or cancel it, ${CONTACT_PHRASE}.`
    );
  }
  if (status === 429) {
    return failure(
      "rate_limited",
      "Too many attempts. Please wait a minute and try again."
    );
  }
  if ((status === 400 || status === 403) && action === "create") {
    return failure(
      "verification",
      "We couldn't verify the request. Please try again."
    );
  }
  if (status === 422 || status === 400) {
    return failure(
      "invalid",
      "Some details were not accepted. Please check the form and try again."
    );
  }
  return failure(
    "unavailable",
    `Booking is unavailable right now. Please try again shortly, or ${CONTACT_PHRASE}.`
  );
}
