/** Client-safe parts of the HR passkey step-up (#4185). */

/** Set in this browser while a passkey step-up is out, holding the page to return to. */
export const PASSKEY_PENDING_KEY = "barrels-hr-passkey-step-up";

export type PasskeyStepUpOutcome = "idle" | "verified" | "failed";

export const PASSKEY_FAILED_MESSAGE =
  "The passkey check did not finish. Nothing was changed. Try again, or use your authenticator code.";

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
