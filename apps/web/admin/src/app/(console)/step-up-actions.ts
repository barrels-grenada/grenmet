"use server";

import { isAuthApiError } from "@barrelsgd/auth";
import type { Route } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";
import { requireGate } from "@/lib/staff-gate";
import type { StepUpFormState } from "@/lib/step-up";
import {
  outcomeForStatus,
  PASSKEY_STEP_UP_ACTION,
  parseStepUpCode,
  stepUpWindowMinutes,
} from "@/lib/step-up";
import {
  createPasskeyStepUpRequest,
  redeemPasskeyStepUp,
  verifyStepUp,
} from "@/lib/step-up-api";

// Verifies the code only. It never runs the action that asked for it: the user
// submits that action again after "Verified for <the API's window> minutes", so
// nothing is retried automatically.

const UNAUTHORIZED = 401;
const SERVER_ERROR = 500;

function outcome(value: StepUpFormState["outcome"]): StepUpFormState {
  return { outcome: value };
}

export async function verifyStepUpAction(
  _previous: StepUpFormState,
  formData: FormData
): Promise<StepUpFormState> {
  const code = parseStepUpCode(formData);
  if (!code) return outcome("malformed");

  const gate = await requireGate("/");
  if (gate.status !== "staff") redirect("/");

  let verified: Awaited<ReturnType<typeof verifyStepUp>>;
  try {
    verified = await verifyStepUp(gate.accessToken, { code });
  } catch (error) {
    if (!isAuthApiError(error)) throw error;
    if (error.status === UNAUTHORIZED) redirect("/signin?sign_in=expired");
    // A wrong or locked code is an expected outcome; only a fault is reported.
    if (error.status >= SERVER_ERROR) reportError(error, "admin-step-up");
    return outcome(outcomeForStatus(error.status));
  }
  // The window the API granted (`AUTH_STEP_UP_MAX_AGE_MINUTES`), never a fixed 10.
  return {
    outcome: "verified",
    minutes: stepUpWindowMinutes(
      verified.step_up_verified_at,
      verified.expires_at
    ),
  };
}

// Passkey step-up (ADR-0082 decision 6). The ceremony runs on the auth site, so this
// admin session asks the API for a single-use request, keeps its id in a cookie only
// the server reads, and sends the person to the auth page with the id in the
// #fragment (never sent to a server). The return redeems it once.

// `__Host-`: Secure, path /, no Domain, so no sibling host can set or shadow it.
const PASSKEY_REQUEST_COOKIE = "__Host-admin_passkey_step_up";
const PASSKEY_REQUEST_SECONDS = 5 * 60;
const FORBIDDEN = 403;
const NOT_FOUND = 404;

/** The auth page address, only when it is on the auth site this app signs in with. */
function authPageUrl(authUrl: string, requestId: string): string | null {
  try {
    const page = new URL(authUrl);
    if (page.origin !== new URL(getAuthConfig().authAppUrl).origin) return null;
    page.hash = `request=${encodeURIComponent(requestId)}`;
    return page.toString();
  } catch {
    return null;
  }
}

export async function startPasskeyStepUpAction(
  _previous: StepUpFormState
): Promise<StepUpFormState> {
  const gate = await requireGate("/");
  if (gate.status !== "staff") redirect("/");

  let target: string | null;
  try {
    const created = await createPasskeyStepUpRequest(gate.accessToken, {
      action: PASSKEY_STEP_UP_ACTION,
    });
    target = authPageUrl(created.auth_url, created.request_id);
    if (target) {
      (await cookies()).set(PASSKEY_REQUEST_COOKIE, created.request_id, {
        httpOnly: true,
        maxAge: PASSKEY_REQUEST_SECONDS,
        path: "/",
        sameSite: "lax",
        secure: true,
      });
    }
  } catch (error) {
    if (!isAuthApiError(error)) throw error;
    if (error.status === UNAUTHORIZED) redirect("/signin?sign_in=expired");
    if (error.status === FORBIDDEN || error.status === NOT_FOUND) {
      return outcome("passkey-unavailable");
    }
    if (error.status >= SERVER_ERROR) reportError(error, "admin-step-up");
    return outcome("failed");
  }
  if (!target) return outcome("failed");
  redirect(target as Route);
}

/** Redeems the request this browser sent to the auth page; verified, or why not. */
export async function redeemPasskeyStepUpAction(): Promise<StepUpFormState> {
  const gate = await requireGate("/");
  if (gate.status !== "staff") redirect("/");
  const store = await cookies();
  const requestId = store.get(PASSKEY_REQUEST_COOKIE)?.value;
  if (!requestId) return outcome("idle");
  // Single use: the cookie goes whatever the answer.
  // Same attributes as set: a `__Host-` cookie is ignored without Secure and path /.
  store.delete({ name: PASSKEY_REQUEST_COOKIE, path: "/", secure: true });
  try {
    const verified = await redeemPasskeyStepUp(gate.accessToken, {
      request_id: requestId,
    });
    return {
      outcome: "verified",
      minutes: stepUpWindowMinutes(
        verified.step_up_verified_at,
        verified.expires_at
      ),
    };
  } catch (error) {
    if (!isAuthApiError(error)) throw error;
    if (error.status === UNAUTHORIZED) redirect("/signin?sign_in=expired");
    if (error.status >= SERVER_ERROR) reportError(error, "admin-step-up");
    return outcome("failed");
  }
}
