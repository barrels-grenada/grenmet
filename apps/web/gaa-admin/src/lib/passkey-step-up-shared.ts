/** Client-safe parts of the GMS portal passkey step-up (#4185). */

/** Set in this browser while a passkey step-up is out, holding the page to return to. */
export const PASSKEY_PENDING_KEY = "barrels-gaa-admin-passkey-step-up";

export type PasskeyStartResult =
  | { outcome: "redirect"; url: string }
  | { outcome: "unavailable" | "failed" };

export type PasskeyRedeemResult = "idle" | "verified" | "failed";

export const PASSKEY_MESSAGES = {
  unavailable:
    "A passkey step-up is not available for this account. Use your authenticator code, or add a passkey in account security.",
  failed:
    "The passkey check did not finish. Nothing was changed. Try again, or use your authenticator code.",
} as const;

/** A same-site path to come back to, or "/" for anything else. */
export function safeReturnPath(value: string | null): string {
  if (
    !value?.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\")
  ) {
    return "/";
  }
  return value;
}
