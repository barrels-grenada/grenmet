/**
 * Validation and fixed notice codes for Barrels Scan onboarding on the organisation
 * page. Zod schemas come from the generated client, so the reason length and the
 * access values always match FastAPI; FastAPI still re-validates everything.
 */

import {
  ticketingMemberAccessUpdateSchema,
  ticketingMemberAddSchema,
} from "@barrelsgd/api-client";
import { z } from "zod";
import type { Parsed } from "@/lib/organisation-form";

export const SCAN_ACCESS_LABELS = {
  none: "No Scan access",
  gate_lead: "Gate lead (gate QR codes)",
  organiser: "Organiser (events, tickets, gate QR codes)",
} as const;

export type ScanAccessValue = keyof typeof SCAN_ACCESS_LABELS;

function text(data: FormData, key: string): string {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
}

const UUID = z.uuid();

export function parseScanAccess(
  data: FormData
): Parsed<z.infer<typeof ticketingMemberAccessUpdateSchema>> {
  const result = ticketingMemberAccessUpdateSchema.safeParse({
    access: text(data, "access"),
    reason: text(data, "reason"),
  });
  return result.success ? { ok: true, value: result.data } : { ok: false };
}

/** The add form only offers gate lead and organiser; "none" is not an add. */
export function parseScanAdd(
  data: FormData
): Parsed<z.infer<typeof ticketingMemberAddSchema>> {
  const user = text(data, "user");
  const target = UUID.safeParse(user).success
    ? { user_id: user }
    : { email: user };
  const access = text(data, "access");
  if (access === "none") return { ok: false };
  const result = ticketingMemberAddSchema.safeParse({
    ...target,
    access,
    reason: text(data, "reason"),
  });
  return result.success ? { ok: true, value: result.data } : { ok: false };
}

export const SCAN_NOTICES = {
  "scan-added": {
    tone: "ok",
    text: "Person added with Scan access. Tell them to add an authenticator in their Barrels account, then sign in at scan.barrels.gd/organiser. The use was recorded.",
  },
  "scan-changed": {
    tone: "ok",
    text: "Scan access changed. The use was recorded.",
  },
  "scan-invalid": {
    tone: "problem",
    text: "That input was not accepted. Give an email or account id, an access level, and a reason of 10 to 500 characters.",
  },
  "scan-mfa": {
    tone: "problem",
    text: "Superuser powers need two-step verification. Set up an authenticator app in your account security, then sign in with it and try again.",
  },
  "scan-no-account": {
    tone: "problem",
    text: "No Barrels account has that email. Ask the person to create a Barrels account first, then add them here. Nothing was changed.",
  },
  "scan-not-entitled": {
    tone: "problem",
    text: "Barrels Scan is not turned on for this organisation. Switch it on under App access first. Nothing was changed.",
  },
  "scan-already": {
    tone: "problem",
    text: "That person is already a member. Change their Scan access in the table instead. Nothing was changed.",
  },
  "scan-owner": {
    tone: "problem",
    text: "Owners and admins already hold every Barrels Scan permission through their role. Change their role to take it away. Nothing was changed.",
  },
  "scan-missing": {
    tone: "problem",
    text: "That account, organisation or membership was not found. Nothing was changed.",
  },
  "scan-throttled": {
    tone: "problem",
    text: "Too many attempts. Wait a minute and try again.",
  },
  "scan-failed": {
    tone: "problem",
    text: "The change could not be saved. Nothing was changed.",
  },
} as const;

export type ScanNoticeCode = keyof typeof SCAN_NOTICES;

export function scanNoticeFor(
  code: string | undefined
): (typeof SCAN_NOTICES)[ScanNoticeCode] | undefined {
  return code && Object.hasOwn(SCAN_NOTICES, code)
    ? SCAN_NOTICES[code as ScanNoticeCode]
    : undefined;
}

export type ScanAction = "add" | "set";

/** Map an API failure to a notice; `known` is false when it should be reported. */
export function scanNoticeForError(
  action: ScanAction,
  status: number,
  detail: string
): { code: ScanNoticeCode; known: boolean } {
  const known = (code: ScanNoticeCode) => ({ code, known: true });
  if (status === 403) {
    if (detail.includes("superuser_mfa_required")) return known("scan-mfa");
    return { code: "scan-failed", known: false };
  }
  if (status === 404) {
    return known(
      action === "add" && detail.includes("Account not found")
        ? "scan-no-account"
        : "scan-missing"
    );
  }
  if (status === 409) {
    if (detail.includes("Turn on Barrels Scan"))
      return known("scan-not-entitled");
    if (detail.includes("Owners and admins")) return known("scan-owner");
    return known(action === "add" ? "scan-already" : "scan-failed");
  }
  if (status === 422 || status === 400) return known("scan-invalid");
  if (status === 429) return known("scan-throttled");
  return { code: "scan-failed", known: false };
}
