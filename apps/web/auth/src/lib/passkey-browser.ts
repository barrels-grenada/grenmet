import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import type { PasskeyOptions } from "./passkey-types";

/*
 * Browser side of the passkey screens. The WebAuthn library loads on demand,
 * so the sign-in page's first-load JavaScript does not grow for people who
 * never see a passkey.
 */

export function loadWebAuthn() {
  return import("@simplewebauthn/browser");
}

/*
 * The one boundary cast for passkey options. The API describes them as a
 * free-form object (its schema is `dict`, so the generated type is too), while
 * the library wants its own JSON shapes. The library checks the shape itself
 * and refuses a malformed request, which ends the ceremony quietly.
 */
export function requestOptions(
  options: PasskeyOptions
): PublicKeyCredentialRequestOptionsJSON {
  return options as unknown as PublicKeyCredentialRequestOptionsJSON;
}

export function creationOptions(
  options: PasskeyOptions
): PublicKeyCredentialCreationOptionsJSON {
  return options as unknown as PublicKeyCredentialCreationOptionsJSON;
}

/** The person backed out, or the ceremony timed out: not an error to show. */
export function isCancelledCeremony(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { name, code } = error as { name?: unknown; code?: unknown };
  return (
    name === "NotAllowedError" ||
    name === "AbortError" ||
    code === "ERROR_CEREMONY_ABORTED"
  );
}

/**
 * An autofill offer that ends without a word: cancelled, or refused by a
 * browser that said it offers passkeys in the autofill list (an embedded one,
 * for example). Nobody asked for that offer, so a refusal is not a failed
 * sign-in: the button and the email code stay.
 */
export function endsAutofillQuietly(error: unknown): boolean {
  return (
    isCancelledCeremony(error) ||
    (error as { name?: unknown } | null)?.name === "NotSupportedError"
  );
}
