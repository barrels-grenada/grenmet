/** Client-safe parts of the GMS portal passkey step-up (#4185). */

/** Set in this browser while a passkey step-up is out, holding the page to return to. */
export const PASSKEY_PENDING_KEY = "barrels-gaa-admin-passkey-step-up";

/**
 * What the passkey is approving; the auth page words each key itself. Payroll reads
 * ask for `view_pay`, the access and organisation writes behind
 * `users/use-step-up-retry.tsx` for `other_admin`, so the page never describes
 * something other than what the stamp unlocks.
 */
export type PasskeyStepUpAction = "view_pay" | "other_admin";

export function isPasskeyStepUpAction(
  value: unknown
): value is PasskeyStepUpAction {
  return value === "view_pay" || value === "other_admin";
}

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
/** Tab, newline and the like: a browser strips them, so `/\t/x` would become `//x`. */
const DELETE_CODE = 127;
const SPACE_CODE = 32;

function hasControlCharacter(value: string): boolean {
  return [...value].some((char) => {
    const code = char.charCodeAt(0);
    return code < SPACE_CODE || code === DELETE_CODE;
  });
}

export function safeReturnPath(value: string | null): string {
  if (
    !value?.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    hasControlCharacter(value)
  ) {
    return "/";
  }
  return value;
}
