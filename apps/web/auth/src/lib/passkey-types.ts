import type { PasskeyOptionsPublic } from "@barrelsgd/api-client";
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/browser";

/** The options object the API returns for a passkey ceremony (generated type). */
export type PasskeyOptions = PasskeyOptionsPublic["options"];

/** What the browser returns from a sign-in or a registration ceremony. */
export type PasskeyAssertion = AuthenticationResponseJSON;
export type PasskeyAttestation = RegistrationResponseJSON;

export type PasskeyStartResult =
  | { readonly ok: true; readonly options: PasskeyOptions }
  // "unavailable": the passkeys flag is off for this environment (the API answers 404).
  // "other-account": the prompt was drawn for an account that is not signed in now.
  | {
      readonly ok: false;
      readonly reason: "unavailable" | "failed" | "other-account";
    };

export interface PasskeySignInResult {
  readonly error: string;
  /**
   * The account also needs an authenticator or recovery code. The ceremony is
   * spent, so the person types the code and starts a fresh ceremony.
   */
  readonly needsCode?: boolean;
  readonly ok: false;
}

export type PasskeyRegisterResult =
  | { readonly ok: true; readonly recoveryCodes: readonly string[] }
  | {
      readonly ok: false;
      readonly error: string;
      /** The prompt was drawn for an account that is not signed in now. */
      readonly otherAccount?: boolean;
    };

/** Plain-language copy. Nothing here says whether an email address has an account. */
export const PASSKEY_SIGN_IN_FAILED =
  "We couldn’t sign you in with a passkey. Use an email code instead.";
export const PASSKEY_CODE_NEEDED =
  "Enter the code from your authenticator app, then use your passkey again.";
export const PASSKEY_ADD_FAILED =
  "We couldn’t add that passkey. Try again, or skip this for now.";
export const PASSKEY_SIGN_IN_AGAIN =
  "Sign in again with an email code, then add your passkey.";
export const PASSKEY_TOO_MANY_TRIES =
  "Too many tries. Wait a few minutes, then try again.";
export const PASSKEY_UNAVAILABLE = "Passkeys are not available right now.";
