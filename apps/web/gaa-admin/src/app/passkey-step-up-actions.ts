"use server";

import { isAuthApiError } from "@barrelsgd/auth";
import { cookies } from "next/headers";
import {
  authPageUrl,
  createPasskeyStepUpRequest,
  PASSKEY_REQUEST_COOKIE,
  PASSKEY_REQUEST_SECONDS,
  redeemPasskeyStepUp,
  sessionAccessToken,
} from "@/lib/passkey-step-up";
import type {
  PasskeyRedeemResult,
  PasskeyStartResult,
  PasskeyStepUpAction,
} from "@/lib/passkey-step-up-shared";
import { isPasskeyStepUpAction } from "@/lib/passkey-step-up-shared";
import { reportError } from "@/lib/report-error";

const FORBIDDEN = 403;
const NOT_FOUND = 404;
const SERVER_ERROR = 500;

/**
 * Starts a passkey step-up: asks the API for a request, keeps its id in a cookie
 * only the server reads, and returns the auth page address (id in the #fragment,
 * never sent to a server) for the browser to open. The refused action is never
 * repeated here.
 */
export async function startPasskeyStepUpAction(
  action: PasskeyStepUpAction
): Promise<PasskeyStartResult> {
  // A client can name any string: only the two keys this app asks for go on.
  if (!isPasskeyStepUpAction(action)) {
    return { outcome: "failed" };
  }
  const accessToken = await sessionAccessToken();
  if (!accessToken) {
    return { outcome: "failed" };
  }
  try {
    const created = await createPasskeyStepUpRequest(accessToken, action);
    const url = authPageUrl(created.auth_url, created.request_id);
    if (!url) {
      return { outcome: "failed" };
    }
    (await cookies()).set(PASSKEY_REQUEST_COOKIE, created.request_id, {
      httpOnly: true,
      maxAge: PASSKEY_REQUEST_SECONDS,
      path: "/",
      sameSite: "lax",
      secure: true,
    });
    return { outcome: "redirect", url };
  } catch (error) {
    if (!isAuthApiError(error)) {
      throw error;
    }
    if (error.status === FORBIDDEN || error.status === NOT_FOUND) {
      return { outcome: "unavailable" };
    }
    if (error.status >= SERVER_ERROR) {
      reportError(error, "gaa-admin-passkey-step-up");
    }
    return { outcome: "failed" };
  }
}

/** Redeems the request this browser sent to the auth page; verified, or why not. */
export async function redeemPasskeyStepUpAction(): Promise<PasskeyRedeemResult> {
  const store = await cookies();
  const requestId = store.get(PASSKEY_REQUEST_COOKIE)?.value;
  if (!requestId) {
    return "idle";
  }
  // Single use: the cookie goes whatever the answer. Same attributes as set, because
  // a `__Host-` cookie is ignored without Secure and path /.
  store.delete({ name: PASSKEY_REQUEST_COOKIE, path: "/", secure: true });
  const accessToken = await sessionAccessToken();
  if (!accessToken) {
    return "failed";
  }
  try {
    await redeemPasskeyStepUp(accessToken, requestId);
    return "verified";
  } catch (error) {
    if (!isAuthApiError(error)) {
      throw error;
    }
    if (error.status >= SERVER_ERROR) {
      reportError(error, "gaa-admin-passkey-step-up");
    }
    return "failed";
  }
}
