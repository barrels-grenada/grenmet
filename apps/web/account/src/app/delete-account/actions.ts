"use server";

import type { UserDeleteMe } from "@barrelsgd/api-client";
import {
  authConfirmIdentityMe,
  authDeleteUserMe,
  authGetAccountSecurity,
  authSendConfirmIdentityCode,
  createClient,
  ResponseError,
} from "@barrelsgd/api-client";
import { clearSessionCookie } from "@barrelsgd/auth/server";
import { redirect } from "next/navigation";
import { getAuthConfig } from "@/lib/auth-config";
import type { ConfirmResult, DeleteAccountState } from "@/lib/delete-account";
import {
  CONFIRM_FIELD,
  DELETE_CONFIRMATION,
  ERASE_FIELD,
  isDeleteConfirmed,
  RECENT_SIGN_IN_REQUIRED_CODE,
} from "@/lib/delete-account";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";

const API_PREFIX = /\/api\/v1(?=\/|$)/u;
const SIGN_IN_AGAIN =
  "Your sign-in has ended. Sign in again, then delete your account.";
const REAUTH_FALLBACK =
  "For your safety, confirm it's you before deleting your account.";
const CONFIRM_FAILED = "We could not check that. Try again in a moment.";
const TOO_MANY = "Too many attempts. Wait a few minutes and try again.";
const FAILED = "Your account could not be deleted. Try again in a moment.";
const BUSY =
  "Your account is not deleted yet: something is being saved right now. Try again in a minute.";
/** Where a deleted account lands: public, since no session is left. */
const DELETED_PATH = "/account-deleted";

function error(message: string): DeleteAccountState {
  return { status: "error", message };
}

/** An isolated client per call keeps one person's token out of shared state. */
function deleteClient(accessToken: string) {
  const config = getAuthConfig();
  const client = createClient({
    baseURL: config.authApiBaseUrl,
    headers: { Authorization: `Bearer ${accessToken}` },
    options: { cache: "no-store" },
  });
  client.interceptors.request.use((request) => ({
    ...request,
    url: request.url.replace(API_PREFIX, config.authApiPrefix),
    signal: AbortSignal.timeout(15_000),
  }));
  return client;
}

/** `detail` and `code` of the API's error body, when they are strings. */
function errorBody(data: unknown): { code: string | null; detail: string } {
  if (typeof data !== "object" || data === null)
    return { code: null, detail: "" };
  const detail = "detail" in data ? data.detail : undefined;
  const code = "code" in data ? data.code : undefined;
  return {
    code: typeof code === "string" ? code : null,
    detail: typeof detail === "string" ? detail.trim() : "",
  };
}

/**
 * What "Confirm it's you" must ask this account for, or null when the lookup
 * fails: the person is then asked to try again, never guessed at.
 */
async function proofNeeds(
  accessToken: string
): Promise<{ hasPassword: boolean; twoStep: boolean } | null> {
  try {
    const security = await authGetAccountSecurity({
      client: deleteClient(accessToken),
    }).unwrap();
    return {
      hasPassword: security.has_password,
      twoStep: security.totp_enabled,
    };
  } catch (caught) {
    reportError(caught, "account-delete-proof");
    return null;
  }
}

async function refusal(
  caught: ResponseError,
  accessToken: string
): Promise<DeleteAccountState | null> {
  const { code, detail } = errorBody(caught.data);
  if (caught.status === 401) return error(SIGN_IN_AGAIN);
  if (caught.status === 403 && code === RECENT_SIGN_IN_REQUIRED_CODE) {
    const needs = await proofNeeds(accessToken);
    if (!needs) return error(CONFIRM_FAILED);
    return {
      status: "reauth",
      message: detail || REAUTH_FALLBACK,
      ...needs,
    };
  }
  // Written for the person: still employed (contact HR first), a superuser, or
  // staff who must sign in with their authenticator.
  if (caught.status === 403 && detail) return error(detail);
  if (caught.status === 429) {
    return error("Too many attempts. Wait a few minutes and try again.");
  }
  // The API says when to come back: nothing was deleted, by design. A 503 without
  // that is an outage, and is reported.
  if (caught.status === 503 && caught.headers.get("retry-after")) {
    return error(BUSY);
  }
  return null;
}

/**
 * Delete the signed-in person's own account (anonymised by the API, ADR-0058).
 * The typed confirmation is checked here as well as in the browser. Once the
 * API has deleted the account, every session has ended there; this app's cookie
 * is cleared on the redirect to `/account-deleted`. A failure to clear it is
 * reported but never turns the deletion into an error.
 */
export async function deleteMyAccountAction(
  _previous: DeleteAccountState,
  formData: FormData
): Promise<DeleteAccountState> {
  const confirmation = formData.get(CONFIRM_FIELD);
  if (typeof confirmation !== "string" || !isDeleteConfirmed(confirmation)) {
    return error(`Type ${DELETE_CONFIRMATION} to confirm.`);
  }
  const session = await getSession();
  if (!session) return error(SIGN_IN_AGAIN);

  const body: UserDeleteMe = {
    erase_business_contacts: formData.get(ERASE_FIELD) === "on",
  };
  try {
    await authDeleteUserMe({
      body,
      client: deleteClient(session.accessToken),
    }).unwrap();
  } catch (caught) {
    const state =
      caught instanceof ResponseError
        ? await refusal(caught, session.accessToken)
        : null;
    if (state) return state;
    reportError(caught, "account-delete");
    return error(FAILED);
  }
  try {
    await clearSessionCookie(getAuthConfig());
  } catch (caught) {
    // The account is already gone and its sessions ended on the API; a cookie
    // left behind only names a dead session.
    reportError(caught, "account-delete-cookie");
  }
  redirect(DELETED_PATH);
}

/** The sentence for a refused confirmation: the API's own wording for a wrong or missing proof. */
function confirmRefusal(caught: unknown): ConfirmResult {
  if (!(caught instanceof ResponseError)) {
    reportError(caught, "account-confirm");
    return { ok: false, message: CONFIRM_FAILED };
  }
  if (caught.status === 401) return { ok: false, message: SIGN_IN_AGAIN };
  if (caught.status === 429) return { ok: false, message: TOO_MANY };
  const { detail } = errorBody(caught.data);
  if (caught.status === 400 && detail) return { ok: false, message: detail };
  reportError(caught, "account-confirm");
  return { ok: false, message: CONFIRM_FAILED };
}

/** Email the 6-digit code an account with no password confirms with. */
export async function sendConfirmCodeAction(): Promise<ConfirmResult> {
  const session = await getSession();
  if (!session) return { ok: false, message: SIGN_IN_AGAIN };
  try {
    await authSendConfirmIdentityCode({
      client: deleteClient(session.accessToken),
    }).unwrap();
    return { ok: true };
  } catch (caught) {
    if (caught instanceof ResponseError && caught.status === 429) {
      const { detail } = errorBody(caught.data);
      return { ok: false, message: detail || TOO_MANY };
    }
    return confirmRefusal(caught);
  }
}

/** The password is sent exactly as typed: trimming would break one with edge spaces. */
function rawField(formData: FormData, name: string): string | undefined {
  const value = formData.get(name);
  return typeof value === "string" && value ? value : undefined;
}

function field(formData: FormData, name: string): string | undefined {
  const value = formData.get(name);
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * "Confirm it's you" (#3083): the password or emailed code, and the app's code
 * when two-step is on. The person stays signed in on every device; the API
 * stamps this session for ten minutes and the deletion can then go ahead.
 */
export async function confirmItsYouAction(
  formData: FormData
): Promise<ConfirmResult> {
  const session = await getSession();
  if (!session) return { ok: false, message: SIGN_IN_AGAIN };
  try {
    await authConfirmIdentityMe({
      body: {
        password: rawField(formData, "password"),
        email_code: field(formData, "email_code"),
        code: field(formData, "code"),
      },
      client: deleteClient(session.accessToken),
    }).unwrap();
    return { ok: true };
  } catch (caught) {
    return confirmRefusal(caught);
  }
}
