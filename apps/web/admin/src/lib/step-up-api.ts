import "server-only";
import type {
  StepUpRequest,
  StepUpRequestCreate,
  StepUpRequestRef,
} from "@barrelsgd/api-client";
import {
  stepUpPublicSchema,
  stepUpRequestCreatedSchema,
} from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";

/** Verifies an authenticator code on this admin session (`POST /auth/sessions/me/step-up`). */
export function verifyStepUp(accessToken: string, body: StepUpRequest) {
  return authApiFetch(
    getAuthConfig(),
    "/auth/sessions/me/step-up",
    stepUpPublicSchema,
    { accessToken, method: "POST", body }
  );
}

/** Asks for a passkey step-up of this session (`POST /auth/passkeys/step-up/requests`). */
export function createPasskeyStepUpRequest(
  accessToken: string,
  body: StepUpRequestCreate
) {
  return authApiFetch(
    getAuthConfig(),
    "/auth/passkeys/step-up/requests",
    stepUpRequestCreatedSchema,
    { accessToken, method: "POST", body }
  );
}

/** Redeems a request the auth site verified (`POST /auth/passkeys/step-up/redeem`). */
export function redeemPasskeyStepUp(
  accessToken: string,
  body: StepUpRequestRef
) {
  return authApiFetch(
    getAuthConfig(),
    "/auth/passkeys/step-up/redeem",
    stepUpPublicSchema,
    { accessToken, method: "POST", body }
  );
}
