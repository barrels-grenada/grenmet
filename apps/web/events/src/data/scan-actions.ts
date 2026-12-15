"use server";

import { eventsOrgCreateScanJob, ResponseError } from "@barrelsgd/api-client";
import { z } from "zod";
import { apiOptions } from "@/lib/api";
import { reportError } from "@/lib/report-error";
import { SIGN_IN_REQUIRED } from "./action-result";
import { resolveOrgContext } from "./org-context";
import { detailOfData } from "./validation-detail";

/**
 * Opens Scan for one event (ADR-0076, #4002). The browser sends only the event
 * id; the organisation comes from the member's own workspace on the server and
 * FastAPI checks the door-scanning key (`events.door.scan`). The answer is the
 * single-use link that opens Scan on the member's own phone or laptop. The link
 * carries a secret in its fragment: it is returned once, never stored, logged or
 * reported.
 */
export type OpenScanResult =
  | { readonly grantLink: string; readonly ok: true }
  | {
      readonly error: string;
      readonly ok: false;
      /** The API refused this member the door-scanning key: the button goes away. */
      readonly forbidden?: true;
    };

export const SCAN_FORBIDDEN =
  "Your role here can't open Scan. Ask an organisation admin to give you the door-scanning role.";
const NO_ORGANISATION =
  "This organiser isn't linked to an organisation yet, so Scan can't be opened.";
const NOT_CONFIGURED = "Scan isn't set up on this server yet. Try again later.";
const COULDNT_OPEN = "Couldn't open Scan. Try again.";
const NOT_FOUND = "That event isn't in your organisation.";

const listingId = z.uuid();

/** Only an https link (http on localhost for development) is ever followed. */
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

function refusal(error: ResponseError): OpenScanResult {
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
        error:
          detailOfData(error.data) ?? "Scan can't be opened for this event.",
      };
    case 503:
      return { ok: false, error: NOT_CONFIGURED };
    default:
      reportError(error, "events-open-scan");
      return { ok: false, error: COULDNT_OPEN };
  }
}

/** Creates the Scan job for an event and returns the link that opens it. */
export async function openScan(
  input: z.input<typeof listingId>
): Promise<OpenScanResult> {
  const parsed = listingId.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: COULDNT_OPEN };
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
    const created = await eventsOrgCreateScanJob({
      ...(await apiOptions(context.accessToken)),
      headers: { "X-Barrels-Organisation": context.organisationId },
      path: { listing_id: parsed.data },
    }).unwrap();
    const link = safeLink(created.grant_link);
    if (link === null) {
      reportError(
        new Error("Scan grant link was not an https address"),
        "events-open-scan"
      );
      return { ok: false, error: COULDNT_OPEN };
    }
    return { ok: true, grantLink: link };
  } catch (error) {
    if (error instanceof ResponseError) {
      return refusal(error);
    }
    reportError(error, "events-open-scan");
    return { ok: false, error: COULDNT_OPEN };
  }
}
