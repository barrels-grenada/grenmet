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
  accountAccessToken,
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

export type SecondStepOptions =
  | { ok: true; options: Record<string, unknown> }
  | CeremonyFailure;
export type SecondStepDone = { ok: true } | CeremonyFailure;

/** 409: this sign-in already passed two-step, so there is nothing left to do. */
function alreadyDone(error: unknown): boolean {
  return isAuthApiError(error) && error.status === CONFLICT;
}

export async function secondStepOptionsAction(): Promise<SecondStepOptions> {
  const token = await accountAccessToken();
  if (!token) return { ok: false, reason: "sign-in" };
  try {
    const started = await authApiFetch(
      getAuthConfig(),
      "/auth/passkeys/second-step/options",
      passkeyOptionsPublicSchema,
      { accessToken: token, method: "POST" }
    );
    (await cookies()).set(
      ceremonyCookieName(CEREMONY_COOKIE),
      started.ceremony_token,
      ceremonyCookieOptions()
    );
    return { ok: true, options: started.options };
  } catch (error) {
    return ceremonyFailure(error);
  }
}

export async function secondStepVerifyAction(
  credential: PasskeyCeremonyVerify["credential"]
): Promise<SecondStepDone> {
  const token = await accountAccessToken();
  if (!token) return { ok: false, reason: "sign-in" };
  const store = await cookies();
  const name = ceremonyCookieName(CEREMONY_COOKIE);
  const ceremony = store.get(name)?.value;
  deleteCeremonyCookie(store, CEREMONY_COOKIE);
  if (!ceremony) return { ok: false, reason: "failed" };
  try {
    await authApiFetch(
      getAuthConfig(),
      "/auth/passkeys/second-step/verify",
      twoStepPassedSchema,
      {
        accessToken: token,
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
  code: string
): Promise<SecondStepDone> {
  const clean = code.replace(/[\s-]/gu, "");
  if (clean.length < RECOVERY_MIN || clean.length > RECOVERY_MAX) {
    return { ok: false, reason: "failed" };
  }
  const token = await accountAccessToken();
  if (!token) return { ok: false, reason: "sign-in" };
  try {
    await authApiFetch(
      getAuthConfig(),
      "/auth/passkeys/second-step/recovery",
      twoStepPassedSchema,
      { accessToken: token, method: "POST", body: { code: clean } }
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
