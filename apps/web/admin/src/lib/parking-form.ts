/**
 * Validation and fixed notices for Parking access on the organisation page. The
 * schemas come from the generated client; FastAPI checks everything again.
 */

import {
  carparkMemberAccessUpdateSchema,
  carparkMemberAddSchema,
} from "@barrelsgd/api-client";
import { z } from "zod";
import type { Parsed } from "@/lib/organisation-form";

export const PARKING_ACCESS_LABELS = {
  none: "No Parking access",
  attendant: "Attendant (record how full a car park is)",
  manager: "Manager (also adds and changes car parks)",
} as const;

export type ParkingAccess = keyof typeof PARKING_ACCESS_LABELS;

const UUID = z.uuid();

function text(data: FormData, key: string): string {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
}

export function parseParkingAccess(
  data: FormData
): Parsed<z.infer<typeof carparkMemberAccessUpdateSchema>> {
  const result = carparkMemberAccessUpdateSchema.safeParse({
    access: text(data, "access"),
    reason: text(data, "reason"),
  });
  return result.success ? { ok: true, value: result.data } : { ok: false };
}

export function parseParkingAdd(
  data: FormData
): Parsed<z.infer<typeof carparkMemberAddSchema>> {
  const user = text(data, "user");
  const result = carparkMemberAddSchema.safeParse({
    ...(UUID.safeParse(user).success ? { user_id: user } : { email: user }),
    access: text(data, "access"),
    reason: text(data, "reason"),
  });
  return result.success ? { ok: true, value: result.data } : { ok: false };
}

const PAGE = /^[1-9]\d{0,3}$/u;

/** The page of the members list in the address or a form; the first if unclear. */
export function parseParkingPage(value: unknown): number {
  return typeof value === "string" && PAGE.test(value) ? Number(value) : 1;
}

const PARKING_NOTICES = {
  "parking-added": {
    tone: "ok",
    text: "Person added. They can now sign in to the Parking app. The change was recorded.",
  },
  "parking-added-no-sign-in": {
    tone: "ok",
    text: "Person added, but their account cannot sign in to the Parking app yet. Check the account under People. The change was recorded.",
  },
  "parking-changed": {
    tone: "ok",
    text: "Parking access changed. The change was recorded.",
  },
  "parking-invalid": {
    tone: "problem",
    text: "That input was not accepted. Give an email or account id, an access level, and a reason of 10 to 500 characters.",
  },
  "parking-mfa": {
    tone: "problem",
    text: "Superuser powers need two-step verification. Set up an authenticator app in your account security, then sign in with it and try again.",
  },
  "parking-unverified": {
    tone: "problem",
    text: "That person must verify their email address first. Nothing was changed.",
  },
  "parking-no-account": {
    tone: "problem",
    text: "No Barrels account has that email. Ask the person to create one first. Nothing was changed.",
  },
  "parking-off": {
    tone: "problem",
    text: "Parking is not turned on for this organisation. Switch it on under App access first. Nothing was changed.",
  },
  "parking-suspended": {
    tone: "problem",
    text: "This organisation is suspended. Reactivate it first. Nothing was changed.",
  },
  "parking-already": {
    tone: "problem",
    text: "That person is already a member. Change their access in the list instead. Nothing was changed.",
  },
  "parking-owner": {
    tone: "problem",
    text: "Owners and admins can do everything in Parking through their role. Change their role to take it away. Nothing was changed.",
  },
  "parking-busy": {
    tone: "problem",
    text: "Someone else changed this person's roles at the same moment. Nothing was changed. Check the list, then try again.",
  },
  "parking-inactive": {
    tone: "problem",
    text: "That account is not active. Nothing was changed.",
  },
  "parking-missing": {
    tone: "problem",
    text: "That account, organisation or membership was not found. Nothing was changed.",
  },
  "parking-throttled": {
    tone: "problem",
    text: "Too many attempts. Wait a minute and try again.",
  },
  "parking-failed": {
    tone: "problem",
    text: "It is not known whether the change was saved. Check the list, then try again.",
  },
} as const;

export type ParkingNoticeCode = keyof typeof PARKING_NOTICES;

export function parkingNoticeFor(
  code: string | undefined
): (typeof PARKING_NOTICES)[ParkingNoticeCode] | undefined {
  return code && Object.hasOwn(PARKING_NOTICES, code)
    ? PARKING_NOTICES[code as ParkingNoticeCode]
    : undefined;
}

/** Part of the API's words for each refusal that the page can explain. */
const REFUSALS: Partial<
  Record<number, readonly (readonly [string, ParkingNoticeCode])[]>
> = {
  403: [
    ["superuser_mfa_required", "parking-mfa"],
    ["email_verification_required", "parking-unverified"],
  ],
  404: [
    ["Account not found", "parking-no-account"],
    ["", "parking-missing"],
  ],
  409: [
    ["Turn on Parking", "parking-off"],
    ["suspended", "parking-suspended"],
    ["Owners and admins", "parking-owner"],
    ["Inactive accounts", "parking-inactive"],
    ["already", "parking-already"],
    ["at the same time", "parking-busy"],
  ],
  422: [["", "parking-invalid"]],
  429: [["", "parking-throttled"]],
};

/** The notice for an API failure; undefined when nobody expected it. */
export function parkingNoticeForError(
  status: number,
  detail: string
): ParkingNoticeCode | undefined {
  return REFUSALS[status]?.find(([words]) => detail.includes(words))?.[1];
}
