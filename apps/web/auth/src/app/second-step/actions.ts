"use server";

import type { PasskeyCeremonyVerify } from "@barrelsgd/api-client";
import {
  passkeyOptionsPublicSchema,
  twoStepPassedSchema,
} from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import { cookies } from "next/headers";
import { getAuthConfig } from "@/lib/auth-config";
import type { CeremonyFailure } from "@/lib/passkey-ceremony";
import {
  accountSession,
  ceremonyCookieName,
  ceremonyCookieOptions,
  ceremonyFailure,
  deleteCeremonyCookie,
} from "@/lib/passkey-ceremony";
import { isAuthApiError } from "@/lib/session";

// The passkey second step of an account session (ADR-0082 decision 6): privileged
// staff who are not superusers pass two-step with a passkey, or a recovery code when
// the passkey is lost. The session already exists; these calls give it the stamp the
// app handoff needs. The ceremony token stays in a server-only cookie and is used up
// by the first verify, right or wrong.

const CEREMONY_COOKIE = "second_step_ceremony";
const CONFLICT = 409;
const BAD_REQUEST = 400;
const RECOVERY_MIN = 6;
const RECOVERY_MAX = 32;

/** "other-account": the screen was drawn for an account that is not signed in now. */
export type SecondStepFailure =
  | CeremonyFailure
  | { ok: false; reason: "other-account" };
export type SecondStepOptions =
  | { ok: true; options: Record<string, unknown> }
  | { ok: true; alreadyDone: true }
  | SecondStepFailure;
export type SecondStepDone = { ok: true } | SecondStepFailure;

/** An access token for `account`, the id the screen was drawn for, and no other. */
async function accessTokenFor(
  account: string
): Promise<{ ok: true; token: string } | SecondStepFailure> {
  const session = await accountSession();
  if (!session) return { ok: false, reason: "sign-in" };
  if (session.id !== account) return { ok: false, reason: "other-account" };
  return { ok: true, token: session.accessToken };
}

/** 409: this sign-in already passed two-step, so there is nothing left to do. */
function alreadyDone(error: unknown): boolean {
  return isAuthApiError(error) && error.status === CONFLICT;
}

export async function secondStepOptionsAction(
  account: string
): Promise<SecondStepOptions> {
  const access = await accessTokenFor(account);
  if (!access.ok) return access;
  try {
    const started = await authApiFetch(
      getAuthConfig(),
      "/auth/passkeys/second-step/options",
      passkeyOptionsPublicSchema,
      { accessToken: access.token, method: "POST" }
    );
    (await cookies()).set(
      ceremonyCookieName(CEREMONY_COOKIE),
      started.ceremony_token,
      ceremonyCookieOptions()
    );
    return { ok: true, options: started.options };
  } catch (error) {
    return alreadyDone(error)
      ? { ok: true, alreadyDone: true }
      : ceremonyFailure(error);
  }
}

export async function secondStepVerifyAction(
  credential: PasskeyCeremonyVerify["credential"],
  account: string
): Promise<SecondStepDone> {
  const store = await cookies();
  const name = ceremonyCookieName(CEREMONY_COOKIE);
  const ceremony = store.get(name)?.value;
  const access = await accessTokenFor(account);
  // The ceremony in the cookie may be the one of who is signed in now: leave it.
  if (!access.ok) return access;
  deleteCeremonyCookie(store, CEREMONY_COOKIE);
  if (!ceremony) return { ok: false, reason: "failed" };
  try {
    await authApiFetch(
      getAuthConfig(),
      "/auth/passkeys/second-step/verify",
      twoStepPassedSchema,
      {
        accessToken: access.token,
        method: "POST",
        body: { ceremony_token: ceremony, credential },
      }
    );
    return { ok: true };
  } catch (error) {
    return alreadyDone(error) ? { ok: true } : ceremonyFailure(error);
  }
}

export async function secondStepRecoveryAction(
  code: string,
  account: string
): Promise<SecondStepDone> {
  const clean = code.replace(/[\s-]/gu, "");
  if (clean.length < RECOVERY_MIN || clean.length > RECOVERY_MAX) {
    return { ok: false, reason: "failed" };
  }
  const access = await accessTokenFor(account);
  if (!access.ok) return access;
  try {
    await authApiFetch(
      getAuthConfig(),
      "/auth/passkeys/second-step/recovery",
      twoStepPassedSchema,
      { accessToken: access.token, method: "POST", body: { code: clean } }
    );
    return { ok: true };
  } catch (error) {
    if (alreadyDone(error)) return { ok: true };
    // A wrong code is an expected answer, not a fault.
    if (isAuthApiError(error) && error.status === BAD_REQUEST) {
      return { ok: false, reason: "failed" };
    }
    return ceremonyFailure(error);
  }
}
