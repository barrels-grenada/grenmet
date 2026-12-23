"use server";

import type {
  ListingUpsert,
  OrganiserCreate,
  OrganiserProfileUpdate,
  ProfileUpdate,
  ReportCreate,
  SuggestionCreate,
} from "@barrelsgd/api-client";
import {
  eventsAcceptConnection,
  eventsAdmitTicket,
  eventsBlockMember,
  eventsCancelEvent,
  eventsCancelListingRsvp,
  eventsCancelMyTicket,
  eventsClaimTickets,
  eventsCloseTill,
  eventsCreateManagedListing,
  eventsCreateReport,
  eventsCreateSuggestion,
  eventsFollowOrganiser,
  eventsJoinGroup,
  eventsLeaveGroup,
  eventsOpenThread,
  eventsOpenTill,
  eventsPostponeEvent,
  eventsRefundTicket,
  eventsRemoveConnection,
  eventsRequestConnection,
  eventsRequestOrganiser,
  eventsResubmitOrganiser,
  eventsRsvpListing,
  eventsSaveListing,
  eventsSellOutletTickets,
  eventsSendMessage,
  eventsSetOrganiserLogo,
  eventsUnblockMember,
  eventsUnfollowOrganiser,
  eventsUnsaveListing,
  eventsUpdateManagedListing,
  eventsUpdateMyProfile,
  eventsUpdateOrganiserProfile,
  ResponseError,
  storageCompleteUpload,
  storageCreateUpload,
} from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import { apiOptions } from "@/lib/api";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";
import type { ActionResult } from "./action-result";
import { SIGN_IN_REQUIRED } from "./action-result";
import {
  toDoorAdmission,
  toMyOrder,
  toOutletSale,
  toRefund,
  toTill,
} from "./api-mappers";
import { ERROR_CODES, errorCodeOf } from "./error-code";
import { rememberListing } from "./event-choice";
import { getManagedAccess } from "./events-api";
import { friendlyConflict } from "./order-errors";
import { chosenOrganiser, rememberOrganiser } from "./organiser-choice";
import { detailOfData } from "./validation-detail";

/**
 * Every Events write goes through here: the member's token is read from the
 * session cookie on the server and never reaches the browser. Expected
 * failures (validation, rate limits, safety rules) return the API's message;
 * anything else is reported and replaced with a generic one.
 */

type Options = Awaited<ReturnType<typeof apiOptions>>;

/** What the API answers (503) when card checkout is configured but cannot start. */
const CARD_UNAVAILABLE =
  "Card payments are temporarily unavailable. Try again in a moment.";
/** A replay found an order that already expired (409); start over with a new key. */
const ATTEMPT_EXPIRED = "That attempt expired. Start a new one.";
const GENERIC_FAILURE = "Something went wrong. Try again shortly.";
/**
 * A rate limit (429) answers with no `detail` and can count by the minute or the hour,
 * so no waiting time is named. The daily upload limit (`UPLOAD_DAILY_LIMIT`) and the
 * limit on page address changes carry a sentence of their own, which is shown.
 */
const TOO_MANY_TRIES = "Too many tries in a short time. Try again later.";

function detailOf(error: ResponseError): string | null {
  return detailOfData(error.data);
}

async function run<T>(
  area: string,
  call: (options: Options) => Promise<T>,
  {
    requireSession = true,
    explainConflict = false,
  }: { explainConflict?: boolean; requireSession?: boolean } = {}
): Promise<ActionResult<T>> {
  const session = await getSession();
  if (!session && requireSession) {
    return { ok: false, error: SIGN_IN_REQUIRED };
  }
  try {
    const data = await call(await apiOptions(session?.accessToken));
    revalidatePath("/", "layout");
    return { ok: true, data };
  } catch (error) {
    return failureOf(error, area, explainConflict);
  }
}

/** Maps a thrown API error to the failure the UI shows (reports unexpected ones). */
function failureOf(
  error: unknown,
  area: string,
  explainConflict: boolean
): ActionResult<never> {
  if (!(error instanceof ResponseError)) {
    reportError(error, area);
    return { ok: false, error: GENERIC_FAILURE };
  }
  const detail = detailOf(error);
  const code = errorCodeOf(error.data);
  if (error.status === 401) {
    return { ok: false, error: SIGN_IN_REQUIRED };
  }
  if (error.status === 503 && code === ERROR_CODES.cardPaymentUnavailable) {
    return { ok: false, error: CARD_UNAVAILABLE, freshKey: true };
  }
  if (error.status === 409 && code === ERROR_CODES.attemptExpired) {
    return { ok: false, error: ATTEMPT_EXPIRED, freshKey: true };
  }
  if (error.status === 429) {
    return { ok: false, error: detail ?? TOO_MANY_TRIES };
  }
  if (
    (error.status >= 400 && error.status < 500) ||
    (error.status === 503 && code === ERROR_CODES.uploadsNotConfigured)
  ) {
    const message =
      explainConflict && error.status === 409
        ? friendlyConflict(detail)
        : detail;
    return {
      ok: false,
      error: message ?? "That didn't work. Check it and try again.",
    };
  }
  reportError(error, area);
  // A bare 5xx keeps the key: a gateway error can follow a committed order, and
  // the same key replays that order instead of creating a second one. Only the
  // two server-confirmed cases above (503 payment unavailable, 409 expired) drop it.
  return { ok: false, error: GENERIC_FAILURE };
}

export async function setGoing(slug: string, going: boolean) {
  return await run("events-rsvp", async (options) => {
    const request = going ? eventsRsvpListing : eventsCancelListingRsvp;
    await request({ ...options, path: { slug } });
  });
}

/**
 * Claims tickets. Free tiers issue at once; a paid tier returns an order that
 * waits for payment (`checkoutUrl` to send the buyer to, or null when the
 * organiser records the payment by hand). The idempotency key makes a retried
 * submit converge on the same order.
 */
export async function claimTickets(
  slug: string,
  items: readonly { readonly quantity: number; readonly tierId: string }[],
  idempotencyKey?: string,
  turnstileToken?: string
) {
  return await run(
    "events-tickets",
    async (options) => {
      const order = await eventsClaimTickets({
        ...options,
        path: { slug },
        body: {
          items: items.map((item) => ({
            tier_id: item.tierId,
            quantity: item.quantity,
          })),
          ...(turnstileToken ? { turnstile_token: turnstileToken } : {}),
        },
        ...(idempotencyKey
          ? { headers: { "Idempotency-Key": idempotencyKey } }
          : {}),
      }).unwrap();
      return toMyOrder(order);
    },
    { explainConflict: true }
  );
}

export async function cancelTicket(ticketId: string) {
  return await run(
    "events-ticket-cancel",
    async (options) => {
      await eventsCancelMyTicket({
        ...options,
        path: { ticket_id: ticketId },
      });
    },
    { explainConflict: true }
  );
}

export async function setSaved(slug: string, saved: boolean) {
  return await run("events-save", async (options) => {
    const request = saved ? eventsSaveListing : eventsUnsaveListing;
    await request({ ...options, path: { slug } });
  });
}

export async function setFollowing(slug: string, following: boolean) {
  return await run("events-follow", async (options) => {
    const request = following ? eventsFollowOrganiser : eventsUnfollowOrganiser;
    await request({ ...options, path: { slug } });
  });
}

/** Resolves to the API's message, e.g. "Request sent" for approval groups. */
export async function setMembership(slug: string, join: boolean) {
  return await run("events-group", async (options) => {
    if (join) {
      return (await eventsJoinGroup({ ...options, path: { slug } }).unwrap())
        .message;
    }
    await eventsLeaveGroup({ ...options, path: { slug } });
    return null;
  });
}

export async function requestConnection(handle: string) {
  return await run("events-connect", async (options) => {
    await eventsRequestConnection({ ...options, body: { handle } });
  });
}

export async function acceptConnection(connectionId: string) {
  return await run("events-connect", async (options) => {
    await eventsAcceptConnection({
      ...options,
      path: { connection_id: connectionId },
    });
  });
}

export async function removeConnection(connectionId: string) {
  return await run("events-connect", async (options) => {
    await eventsRemoveConnection({
      ...options,
      path: { connection_id: connectionId },
    });
  });
}

export async function setBlocked(handle: string, blocked: boolean) {
  return await run("events-block", async (options) => {
    const request = blocked ? eventsBlockMember : eventsUnblockMember;
    await request({ ...options, path: { handle } });
  });
}

export async function reportSubject(report: ReportCreate) {
  return await run("events-report", async (options) => {
    await eventsCreateReport({ ...options, body: report });
  });
}

/** Opens (or finds) a direct thread; the caller navigates to it. */
export async function openDirectThread(handle: string) {
  return await run("events-thread", async (options) => {
    const thread = await eventsOpenThread({
      ...options,
      body: { handle },
    }).unwrap();
    return thread.id;
  });
}

export async function sendMessage(threadId: string, body: string) {
  return await run("events-message", async (options) => {
    await eventsSendMessage({
      ...options,
      path: { thread_id: threadId },
      body: { body },
    });
  });
}

/** Signed-in members only: a visitor is sent to sign in (account-required rule). */
export async function suggestEvent(suggestion: SuggestionCreate) {
  return await run("events-suggest", async (options) => {
    await eventsCreateSuggestion({ ...options, body: suggestion });
  });
}

export async function updateProfile(update: ProfileUpdate) {
  return await run("events-profile", async (options) => {
    await eventsUpdateMyProfile({ ...options, body: update });
  });
}

/** Creates (no id) or updates an organiser listing; resolves to its id. */
export async function saveListing(id: string | null, listing: ListingUpsert) {
  const organiser = await chosenOrganiser();
  const query = organiser ? { organiser } : {};
  return await run("events-listing", async (options) => {
    const saved = id
      ? await eventsUpdateManagedListing({
          ...options,
          path: { listing_id: id },
          query,
          body: listing,
        }).unwrap()
      : await eventsCreateManagedListing({
          ...options,
          query,
          body: listing,
        }).unwrap();
    return saved.id;
  });
}

/** Remembers which organiser the /dash console acts for. */
export async function switchOrganiser(slug: string) {
  await rememberOrganiser(slug);
  revalidatePath("/dash", "layout");
}

/**
 * Remembers the event the member opened, for the organiser nav's event links.
 * No revalidation: it changes only a cookie, and the next page read uses it.
 */
export async function rememberEventChoice(listingId: string) {
  await rememberListing(listingId);
}

/** Creates an organiser account for the member (unverified until reviewed). */
export async function requestOrganiser(organiser: OrganiserCreate) {
  return await run("events-organiser-request", async (options) => {
    const created = await eventsRequestOrganiser({
      ...options,
      body: organiser,
    }).unwrap();
    await rememberOrganiser(created.slug);
    return created.slug;
  });
}

/**
 * Puts a rejected organiser back in the moderation queue. The organiser is
 * resolved here the way the /dash page resolves it (`getManagedAccess`: the
 * cookie, or the default organiser when it is absent or stale), never sent by
 * the browser, and the API checks they own or administer it. A 409 means it is
 * no longer rejected (a double click, or a moderator already decided): the
 * outcome is "unchanged", not an error, so a repeat converges.
 */
export async function resubmitOrganiser(): Promise<
  ActionResult<"resubmitted" | "unchanged">
> {
  const session = await getSession();
  if (!session) {
    return { ok: false, error: SIGN_IN_REQUIRED };
  }
  try {
    const access = await getManagedAccess();
    const organiser =
      access.kind === "ok" ? access.workspace.organiser.slug : undefined;
    await eventsResubmitOrganiser({
      ...(await apiOptions(session.accessToken)),
      ...(organiser ? { query: { organiser } } : {}),
    }).unwrap();
    revalidatePath("/", "layout");
    return { ok: true, data: "resubmitted" };
  } catch (error) {
    if (
      error instanceof ResponseError &&
      error.status === 409 &&
      errorCodeOf(error.data) === ERROR_CODES.organisationNotRejected
    ) {
      revalidatePath("/", "layout");
      return { ok: true, data: "unchanged" };
    }
    return failureOf(error, "events-organiser", false);
  }
}

/**
 * Admits a ticket at the door from a scanned QR token or a typed code. The
 * idempotency key lets a retried scan replay its own success.
 */
export async function admitTicket(
  listingId: string,
  code: string,
  idempotencyKey: string
) {
  const organiser = await chosenOrganiser();
  return await run("events-admission", async (options) =>
    toDoorAdmission(
      await eventsAdmitTicket({
        ...options,
        path: { listing_id: listingId },
        query: organiser ? { organiser } : {},
        body: { code, idempotency_key: idempotencyKey },
      }).unwrap()
    )
  );
}

/** Opens today's cash till for the signed-in staff member. */
export async function openTill(listingId: string, openingFloatMinor: number) {
  const organiser = await chosenOrganiser();
  return await run("events-till", async (options) =>
    toTill(
      await eventsOpenTill({
        ...options,
        path: { listing_id: listingId },
        query: organiser ? { organiser } : {},
        body: { opening_float_minor: openingFloatMinor },
      }).unwrap()
    )
  );
}

/** Closes the till with the counted cash; the result shows the difference. */
export async function closeTill(
  listingId: string,
  countedMinor: number,
  note: string
) {
  const organiser = await chosenOrganiser();
  return await run("events-till", async (options) =>
    toTill(
      await eventsCloseTill({
        ...options,
        path: { listing_id: listingId },
        query: organiser ? { organiser } : {},
        body: { counted_minor: countedMinor, note: note.trim() || null },
      }).unwrap()
    )
  );
}

/**
 * Sells tickets for cash at the outlet. The idempotency key makes a retried
 * submit replay the original sale instead of selling twice.
 */
export async function sellOutletTickets(
  listingId: string,
  sale: {
    readonly amountCollectedMinor: number;
    readonly buyerName: string;
    readonly buyerPhone: string;
    readonly idempotencyKey: string;
    readonly items: readonly {
      readonly quantity: number;
      readonly tierId: string;
    }[];
  }
) {
  const organiser = await chosenOrganiser();
  return await run("events-outlet", async (options) =>
    toOutletSale(
      await eventsSellOutletTickets({
        ...options,
        path: { listing_id: listingId },
        query: organiser ? { organiser } : {},
        body: {
          items: sale.items.map((item) => ({
            tier_id: item.tierId,
            quantity: item.quantity,
          })),
          amount_collected_minor: sale.amountCollectedMinor,
          buyer_name: sale.buyerName.trim() || null,
          buyer_phone: sale.buyerPhone.trim() || null,
          idempotency_key: sale.idempotencyKey,
        },
      }).unwrap()
    )
  );
}

/** Cancels a published event; every valid ticket is cancelled and holders hear. */
export async function cancelEvent(listingId: string) {
  const organiser = await chosenOrganiser();
  return await run("events-cancel", async (options) => {
    const result = await eventsCancelEvent({
      ...options,
      path: { listing_id: listingId },
      query: organiser ? { organiser } : {},
      body: { confirm: true },
    }).unwrap();
    return { ticketsCancelled: result.tickets_cancelled };
  });
}

/** Moves a published event to new times; tickets stay valid. */
export async function postponeEvent(
  listingId: string,
  startsAt: string,
  endsAt: string
) {
  const organiser = await chosenOrganiser();
  return await run("events-postpone", async (options) => {
    await eventsPostponeEvent({
      ...options,
      path: { listing_id: listingId },
      query: organiser ? { organiser } : {},
      body: { starts_at: startsAt, ends_at: endsAt },
    }).unwrap();
  });
}

/** Records cash or bank money handed back for an outlet cash ticket. */
export async function refundTicket(
  listingId: string,
  ticketId: string,
  refund: {
    readonly amountMinor: number;
    readonly method: "cash" | "bank";
    readonly reference: string;
  }
) {
  const organiser = await chosenOrganiser();
  return await run("events-refund", async (options) =>
    toRefund(
      await eventsRefundTicket({
        ...options,
        path: { listing_id: listingId, ticket_id: ticketId },
        query: organiser ? { organiser } : {},
        body: {
          amount_minor: refund.amountMinor,
          method: refund.method,
          reference: refund.reference.trim() || null,
        },
      }).unwrap()
    )
  );
}

const ORGANISATION_HEADER = "X-Barrels-Organisation";

export type UploadPurpose = "listing-image" | "organiser-logo";

/** A presigned PUT the browser sends the file to directly. */
export interface UploadTarget {
  readonly headers: Record<string, string>;
  readonly id: string;
  readonly url: string;
}

/** Step 1 of an image upload: the API checks type and size and presigns a PUT. */
export async function startUpload(
  organisationId: string,
  upload: { contentType: string; purpose: UploadPurpose; sizeBytes: number }
) {
  return await run("events-upload", async (options) => {
    const ticket = await storageCreateUpload({
      ...options,
      headers: { [ORGANISATION_HEADER]: organisationId },
      body: {
        app: "events",
        purpose: upload.purpose,
        content_type: upload.contentType,
        size_bytes: upload.sizeBytes,
      },
    }).unwrap();
    return {
      id: ticket.id,
      url: ticket.url,
      headers: ticket.headers,
    } satisfies UploadTarget;
  });
}

/** Step 3: the API confirms the object arrived; resolves to the stored file id. */
export async function finishUpload(organisationId: string, uploadId: string) {
  return await run("events-upload", async (options) => {
    const stored = await storageCompleteUpload({
      ...options,
      headers: { [ORGANISATION_HEADER]: organisationId },
      path: { upload_id: uploadId },
    }).unwrap();
    return stored.id;
  });
}

/** Settings was opened for one organiser, but another is chosen now (another tab). */
const ORGANISER_SWITCHED =
  "You switched organiser in another tab, so nothing was saved. Reload Settings to edit the organiser you are on now.";

/**
 * Saves the organiser's public profile from Settings: name, bio and the public
 * links. A blank link clears it; the API validates and normalises each one and
 * logs only the names of the fields that changed. Brand colour is not sent here.
 *
 * `organiserSlug` is the organiser the form was rendered for. When the member
 * has since picked another organiser (the shared cookie changed in another
 * tab), the save is refused and nothing is sent, so A's profile never lands on
 * B. The slug only targets the edit; the API still decides access to it.
 */
export async function saveOrganiserProfile(
  organiserSlug: string,
  profile: Required<
    Pick<
      OrganiserProfileUpdate,
      | "name"
      | "bio"
      | "website_url"
      | "public_email"
      | "public_phone"
      | "whatsapp"
      | "instagram"
      | "facebook"
      | "tiktok"
    >
  >
): Promise<ActionResult<void>> {
  const chosen = await chosenOrganiser();
  if (chosen !== undefined && chosen !== organiserSlug) {
    return { ok: false, error: ORGANISER_SWITCHED };
  }
  return await run("events-organiser-profile", async (options) => {
    await eventsUpdateOrganiserProfile({
      ...options,
      query: { organiser: organiserSlug },
      body: profile,
    });
  });
}

/**
 * Sets (or, with null, clears) the organiser's logo from a completed upload.
 * Bound to the organiser the card was rendered for, like `saveOrganiserProfile`:
 * refused with nothing sent when another organiser has been picked since.
 */
export async function saveOrganiserLogo(
  organiserSlug: string,
  fileId: string | null
): Promise<ActionResult<void>> {
  const chosen = await chosenOrganiser();
  if (chosen !== undefined && chosen !== organiserSlug) {
    return { ok: false, error: ORGANISER_SWITCHED };
  }
  return await run("events-organiser-logo", async (options) => {
    await eventsSetOrganiserLogo({
      ...options,
      query: { organiser: organiserSlug },
      body: { file_id: fileId },
    });
  });
}
