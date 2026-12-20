"use server";

import type { StepUpCeremonyVerify } from "@barrelsgd/api-client";
import {
  passkeyOptionsPublicSchema,
  stepUpCompletedSchema,
  stepUpRequestInfoSchema,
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
import { getSafeReturnTo } from "@/lib/return-to";

// The passkey ceremony of a step-up request (ADR-0082 decision 6). The auth-site
// account session is the person approving; the API checks it is the request's person.
// The ceremony token stays in a cookie only the server reads, as the API asks, and
// is used up by the first verify.

const CEREMONY_COOKIE = "step_up_ceremony";
const FAILED: CeremonyFailure = { ok: false, reason: "failed" };

export type DescribeResult =
  | { ok: true; appLabel: string; action: string | null }
  | CeremonyFailure;

export type OptionsResult =
  | { ok: true; options: Record<string, unknown> }
  | CeremonyFailure;

export type VerifyResult = { ok: true; returnUrl: string } | CeremonyFailure;

export async function describeStepUpAction(
  requestId: string
): Promise<DescribeResult> {
  const token = await accountAccessToken();
  if (!token) return { ok: false, reason: "sign-in" };
  try {
    const info = await authApiFetch(
      getAuthConfig(),
      "/auth/passkeys/step-up/describe",
      stepUpRequestInfoSchema,
      { accessToken: token, method: "POST", body: { request_id: requestId } }
    );
    return { ok: true, appLabel: info.app_label, action: info.action };
  } catch (error) {
    return ceremonyFailure(error);
  }
}

export async function stepUpOptionsAction(
  requestId: string
): Promise<OptionsResult> {
  const token = await accountAccessToken();
  if (!token) return { ok: false, reason: "sign-in" };
  try {
    const started = await authApiFetch(
      getAuthConfig(),
      "/auth/passkeys/step-up/options",
      passkeyOptionsPublicSchema,
      { accessToken: token, method: "POST", body: { request_id: requestId } }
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

export async function stepUpVerifyAction(
  requestId: string,
  credential: StepUpCeremonyVerify["credential"]
): Promise<VerifyResult> {
  const token = await accountAccessToken();
  if (!token) return { ok: false, reason: "sign-in" };
  const store = await cookies();
  const name = ceremonyCookieName(CEREMONY_COOKIE);
  const ceremony = store.get(name)?.value;
  // Single use: the token goes whatever the answer.
  deleteCeremonyCookie(store, CEREMONY_COOKIE);
  if (!ceremony) return FAILED;
  try {
    const done = await authApiFetch(
      getAuthConfig(),
      "/auth/passkeys/step-up/verify",
      stepUpCompletedSchema,
      {
        accessToken: token,
        method: "POST",
        body: { request_id: requestId, ceremony_token: ceremony, credential },
      }
    );
    // The API stored this address when the request was made; it is still only
    // followed on a host this site is allowed to return to.
    const returnUrl = getSafeReturnTo(done.return_url);
    return returnUrl ? { ok: true, returnUrl } : FAILED;
  } catch (error) {
    return ceremonyFailure(error);
  }
}
