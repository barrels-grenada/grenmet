"use server";

import {
  eventsOrgCreateScanJob,
  eventsOrgCreateScanVolunteerInvite,
  eventsOrgListScanVolunteerInvites,
  eventsOrgRevokeScanVolunteerInvite,
  ResponseError,
} from "@barrelsgd/api-client";
import { z } from "zod";
import { apiOptions } from "@/lib/api";
import { reportError } from "@/lib/report-error";
import { SIGN_IN_REQUIRED } from "./action-result";
import { resolveOrgContext } from "./org-context";
import { SCAN_FORBIDDEN } from "./scan-messages";
import { detailOfData } from "./validation-detail";

/**
 * Volunteer links for Scan (ADR-0076, #4003). An organiser with the door-scanning
 * key makes a link for one volunteer's one phone. The link holds a secret in its
 * fragment: it is returned once, never stored, logged or reported, and the API
 * keeps only a hash. The organisation comes from the member's workspace on the
 * server; the browser sends only event and invite ids.
 */
export interface CreatedInvite {
  /** The time the bound phone stops working (ISO). */
  readonly accessUntil: string;
  readonly inviteId: string;
  /** Opens Scan on the volunteer's phone. Shown once. */
  readonly inviteLink: string;
  /** The link must be opened before this (ISO). */
  readonly openBy: string;
}

export type InviteResult =
  | { readonly invite: CreatedInvite; readonly ok: true }
  | {
      readonly error: string;
      readonly ok: false;
      /** The member lacks the door-scanning key: the controls go away. */
      readonly forbidden?: true;
    };

/** One link in the list: ids, times and state only, never the secret. */
export interface InviteRow {
  readonly accessUntil: string;
  /** A phone has opened it. */
  readonly bound: boolean;
  readonly createdAt: string;
  readonly inviteId: string;
  readonly openBy: string;
  readonly revoked: boolean;
}

export type InviteListResult =
  | {
      /** False once the event is over: no new link can be made. */
      readonly canInvite: boolean;
      readonly invites: readonly InviteRow[];
      readonly ok: true;
    }
  | {
      readonly error: string;
      readonly ok: false;
      readonly forbidden?: true;
    };

export type RevokeResult =
  | { readonly ok: true }
  | {
      readonly error: string;
      readonly ok: false;
      readonly forbidden?: true;
    };

const NO_ORGANISATION =
  "This organiser isn't linked to an organisation yet, so volunteer links can't be made.";
const NOT_CONFIGURED = "Scan isn't set up on this server yet. Try again later.";
const EVENT_OVER =
  "This event has ended, so no new volunteer links can be made.";
const COULDNT_LIST = "Couldn't load the volunteer links. Try again.";
const COULDNT_CREATE = "Couldn't make the volunteer link. Try again.";
const COULDNT_REVOKE = "Couldn't take the link back. Try again.";
const NOT_FOUND = "That event isn't in your organisation.";

const uuid = z.uuid();

/** Only an https link (http on localhost for development) is ever shown. */
function safeLink(value: string): string | null {
  try {
    const url = new URL(value);
    const local = ["localhost", "127.0.0.1"].includes(url.hostname);
    if (url.protocol === "https:" || (url.protocol === "http:" && local)) {
      return url.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function refusal(
  error: ResponseError,
  fallback: string
): { error: string; forbidden?: true; ok: false } {
  switch (error.status) {
    case 401:
      return { ok: false, error: SIGN_IN_REQUIRED };
    case 403:
      return { ok: false, error: SCAN_FORBIDDEN, forbidden: true };
    case 404:
      return { ok: false, error: NOT_FOUND };
    case 409:
      return {
        ok: false,
        error: detailOfData(error.data) ?? fallback,
      };
    case 503:
      return { ok: false, error: NOT_CONFIGURED };
    default:
      reportError(error, "events-volunteer-invite");
      return { ok: false, error: fallback };
  }
}

/**
 * Makes one volunteer link for an event. A link belongs to a Scan job: the
 * event's open job is reused, and a job (whose own single-use grant is never
 * shown and lapses unused) is made only when none is open.
 */
export async function createVolunteerInvite(
  listingId: z.input<typeof uuid>
): Promise<InviteResult> {
  const parsed = uuid.safeParse(listingId);
  if (!parsed.success) {
    return { ok: false, error: COULDNT_CREATE };
  }
  const context = await resolveOrgContext();
  if (!context.ok) {
    return {
      ok: false,
      error:
        context.reason === "signed-out" ? SIGN_IN_REQUIRED : NO_ORGANISATION,
    };
  }
  try {
    const options = {
      ...(await apiOptions(context.accessToken)),
      headers: { "X-Barrels-Organisation": context.organisationId },
    };
    // Two first taps at the same moment can each find no open job and each make
    // one. That is harmless: both jobs are open for the same event, each invite
    // belongs to exactly one, and the list reuses the newest from then on.
    const existing = await eventsOrgListScanVolunteerInvites({
      ...options,
      path: { listing_id: parsed.data },
    }).unwrap();
    if (!existing.can_invite) {
      return { ok: false, error: EVENT_OVER };
    }
    const jobId =
      existing.open_job_id ??
      (
        await eventsOrgCreateScanJob({
          ...options,
          path: { listing_id: parsed.data },
        }).unwrap()
      ).job_id;
    const created = await eventsOrgCreateScanVolunteerInvite({
      ...options,
      path: { listing_id: parsed.data, job_id: jobId },
    }).unwrap();
    const link = safeLink(created.invite_link);
    if (link === null) {
      reportError(
        new Error("Volunteer link was not an https address"),
        "events-volunteer-invite"
      );
      return { ok: false, error: COULDNT_CREATE };
    }
    return {
      ok: true,
      invite: {
        inviteId: created.invite_id,
        inviteLink: link,
        openBy: created.open_by,
        accessUntil: created.access_until,
      },
    };
  } catch (error) {
    if (error instanceof ResponseError) {
      return refusal(error, COULDNT_CREATE);
    }
    reportError(error, "events-volunteer-invite");
    return { ok: false, error: COULDNT_CREATE };
  }
}

/** Every volunteer link of an event, newest first (revoked ones included). */
export async function listVolunteerInvites(
  listingId: z.input<typeof uuid>
): Promise<InviteListResult> {
  const parsed = uuid.safeParse(listingId);
  if (!parsed.success) {
    return { ok: false, error: COULDNT_LIST };
  }
  const context = await resolveOrgContext();
  if (!context.ok) {
    return {
      ok: false,
      error:
        context.reason === "signed-out" ? SIGN_IN_REQUIRED : NO_ORGANISATION,
    };
  }
  try {
    const list = await eventsOrgListScanVolunteerInvites({
      ...(await apiOptions(context.accessToken)),
      headers: { "X-Barrels-Organisation": context.organisationId },
      path: { listing_id: parsed.data },
    }).unwrap();
    return {
      ok: true,
      canInvite: list.can_invite,
      invites: list.invites.map((invite) => ({
        inviteId: invite.invite_id,
        createdAt: invite.created_at,
        bound: invite.bound,
        openBy: invite.open_by,
        accessUntil: invite.access_until,
        revoked: invite.revoked,
      })),
    };
  } catch (error) {
    if (error instanceof ResponseError) {
      return refusal(error, COULDNT_LIST);
    }
    reportError(error, "events-volunteer-invite");
    return { ok: false, error: COULDNT_LIST };
  }
}

/** Takes one volunteer link back; the phone is cut off on its next sync. */
export async function revokeVolunteerInvite(
  listingId: z.input<typeof uuid>,
  inviteId: z.input<typeof uuid>
): Promise<RevokeResult> {
  const listing = uuid.safeParse(listingId);
  const invite = uuid.safeParse(inviteId);
  if (!(listing.success && invite.success)) {
    return { ok: false, error: COULDNT_REVOKE };
  }
  const context = await resolveOrgContext();
  if (!context.ok) {
    return {
      ok: false,
      error:
        context.reason === "signed-out" ? SIGN_IN_REQUIRED : NO_ORGANISATION,
    };
  }
  try {
    await eventsOrgRevokeScanVolunteerInvite({
      ...(await apiOptions(context.accessToken)),
      headers: { "X-Barrels-Organisation": context.organisationId },
      path: { listing_id: listing.data, invite_id: invite.data },
    }).unwrap();
    return { ok: true };
  } catch (error) {
    if (error instanceof ResponseError) {
      return refusal(error, COULDNT_REVOKE);
    }
    reportError(error, "events-volunteer-invite");
    return { ok: false, error: COULDNT_REVOKE };
  }
}
