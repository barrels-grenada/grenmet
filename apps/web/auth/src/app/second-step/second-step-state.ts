import type { CeremonyReason } from "@/lib/passkey-ceremony";

/** Fixed wording per outcome; the API's detail text is never shown. */
export const SECOND_STEP_TEXT: Record<CeremonyReason, string> = {
  failed:
    "That did not work. Try your passkey again, or use a saved recovery code.",
  locked: "Too many wrong tries. Wait a few minutes, then try again.",
  unavailable:
    "This account has no passkey for the second step. Sign in with your authenticator app instead.",
  "sign-in": "Your sign-in ended. Sign in again, then come back to this page.",
};

function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Where to go once the second step passed: a local path only (the app handoff at
 * `/continue`), never another host. Anything else goes to the account home.
 */
export function localReturnTo(value: string | null | undefined): string {
  if (!value) return "/";
  // Raw and percent-decoded: `/%2F%2Fevil.com` must not become `//evil.com` later.
  for (const form of [value, decoded(value)]) {
    if (!form.startsWith("/") || form.startsWith("//")) return "/";
    if (form.includes("\\")) return "/";
  }
  for (const char of `${value}${decoded(value)}`) {
    const code = char.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) return "/";
  }
  return value;
}
