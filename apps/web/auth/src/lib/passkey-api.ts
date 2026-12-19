import "server-only";
import type {
  PasskeyOptionsPublic,
  PasskeyRegistered,
  PasskeyRegisterVerify,
  PasskeySignInVerify,
  SessionLoginResponse,
} from "@barrelsgd/api-client";
import {
  authListPasskeysResponseSchema,
  authPasskeyEligibilityResponseSchema,
  authRegisterOptionsResponseSchema,
  authRegisterVerifyResponseSchema,
  authSignInOptionsResponseSchema,
  authSignInVerifyResponseSchema,
} from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "./auth-config";
import type { PasskeyAssertion, PasskeyAttestation } from "./passkey-types";

/*
 * The passkey routes of the API (ADR-0082, #3092), called through the same
 * server-side fetch as every other auth call: it forwards the visitor address
 * that the rate limits need. Response shapes and request bodies come from
 * @barrelsgd/api-client, never from hand-written types.
 */

export function passkeySignInOptions(): Promise<PasskeyOptionsPublic> {
  return authApiFetch(
    getAuthConfig(),
    "/auth/passkeys/sign-in/options",
    authSignInOptionsResponseSchema,
    { method: "POST" }
  );
}

export function passkeySignInVerify(
  ceremonyToken: string,
  credential: PasskeyAssertion,
  totpCode?: string
): Promise<SessionLoginResponse> {
  const body: PasskeySignInVerify = {
    ceremony_token: ceremonyToken,
    credential: { ...credential },
    ...(totpCode ? { totp_code: totpCode } : {}),
  };
  return authApiFetch(
    getAuthConfig(),
    "/auth/passkeys/sign-in/verify",
    authSignInVerifyResponseSchema,
    { body, method: "POST" }
  );
}

export function passkeyRegisterOptions(
  accessToken: string
): Promise<PasskeyOptionsPublic> {
  return authApiFetch(
    getAuthConfig(),
    "/auth/passkeys/register/options",
    authRegisterOptionsResponseSchema,
    { accessToken, method: "POST" }
  );
}

export function passkeyRegisterVerify(
  accessToken: string,
  ceremonyToken: string,
  credential: PasskeyAttestation
): Promise<PasskeyRegistered> {
  const body: PasskeyRegisterVerify = {
    ceremony_token: ceremonyToken,
    credential: { ...credential },
  };
  return authApiFetch(
    getAuthConfig(),
    "/auth/passkeys/register/verify",
    authRegisterVerifyResponseSchema,
    { accessToken, body, method: "POST" }
  );
}

export function listPasskeys(accessToken: string) {
  return authApiFetch(
    getAuthConfig(),
    "/auth/passkeys",
    authListPasskeysResponseSchema,
    { accessToken, method: "GET" }
  );
}

/** Whether this account may add a passkey now (the API's pilot check). */
export function passkeyEligibility(accessToken: string) {
  return authApiFetch(
    getAuthConfig(),
    "/auth/passkeys/eligibility",
    authPasskeyEligibilityResponseSchema,
    { accessToken, method: "GET" }
  );
}
