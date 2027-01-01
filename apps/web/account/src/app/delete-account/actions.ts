"use server";

import type { UserDeleteMe } from "@barrelsgd/api-client";
import {
  authConfirmIdentityMe,
  authDeleteUserMe,
  authSendConfirmIdentityCode,
  ResponseError,
} from "@barrelsgd/api-client";
import { clearSessionCookie } from "@barrelsgd/auth/server";
import type { Route } from "next";
import { redirect } from "next/navigation";
import { accountApiClient, confirmProofNeeds } from "@/lib/account-api-client";
import { getAuthConfig } from "@/lib/auth-config";
import type { ConfirmResult, DeleteAccountState } from "@/lib/delete-account";
import {
  CONFIRM_FIELD,
  DAYS_FIELD,
  DELETE_CONFIRMATION,
  DELETE_UNKNOWN,
  ERASE_FIELD,
  isDeleteConfirmed,
  RECENT_SIGN_IN_REQUIRED_CODE,
} from "@/lib/delete-account";
import { ACCOUNT_FIELD, accountRefusal } from "@/lib/page-account";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";

const SIGN_IN_AGAIN = "Your sign-in has ended. Sign in again to continue.";
const REAUTH_FALLBACK =
  "For your safety, confirm it's you before deleting your account.";
const CONFIRM_FAILED = "We could not check that. Try again in a moment.";
const TOO_MANY = "Too many attempts. Wait a few minutes and try again.";
const FAILED = "Your account could not be deleted. Try again in a moment.";
const BUSY =
  "Your account is not deleted yet: something is being saved right now. Try again in a minute.";

/**
 * Where a deleted account lands: public, since no session is left. The final date goes
 * along when the account can still be restored: a date alone says nothing of whose.
 */
function deletedPath(restorableUntil: string | null | undefined): Route {
  return (
    restorableUntil
      ? `/account-deleted?${new URLSearchParams({ until: restorableUntil })}`
      : "/account-deleted"
  ) as Route;
}

function error(message: string): DeleteAccountState {
  return { status: "error", message };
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

async function refusal(
  caught: ResponseError,
  accessToken: string
): Promise<DeleteAccountState | null> {
  const { code, detail } = errorBody(caught.data);
  if (caught.status === 401) return error(SIGN_IN_AGAIN);
  if (caught.status === 403 && code === RECENT_SIGN_IN_REQUIRED_CODE) {
    const needs = await confirmProofNeeds(accessToken, "account-delete-proof");
    if (needs === "signed-out") return error(SIGN_IN_AGAIN);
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
  // Deleting does something else by now than the page said: nothing was deleted.
  if (caught.status === 409 && detail) return error(detail);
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
 * Delete the signed-in person's own account (anonymised by the API, ADR-0058), and
 * only the one that the form was drawn for: another person may have signed in since.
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
  // Compared with the session whose token deletes the account, right below.
  const wrongAccount = accountRefusal(
    formData.get(ACCOUNT_FIELD),
    session.userId,
    "Nothing was deleted"
  );
  if (wrongAccount) return error(wrongAccount);

  // What the page said, 0 included: the API refuses when it is another number by now.
  const days = Number(formData.get(DAYS_FIELD) ?? Number.NaN);
  const body: UserDeleteMe = {
    erase_business_contacts: formData.get(ERASE_FIELD) === "on",
    ...(Number.isInteger(days) ? { restore_days: days } : {}),
  };
  let restorableUntil: string | null | undefined;
  try {
    const deleted = await authDeleteUserMe({
      body,
      client: accountApiClient(session.accessToken),
    }).unwrap();
    restorableUntil = deleted.restorable_until;
  } catch (caught) {
    const state =
      caught instanceof ResponseError
        ? await refusal(caught, session.accessToken)
        : null;
    if (state) return state;
    reportError(caught, "account-delete");
    // An outage or a lost answer: it may have been deleted all the same.
    const known = caught instanceof ResponseError && caught.status < 500;
    return error(known ? FAILED : DELETE_UNKNOWN);
  }
  try {
    await clearSessionCookie(getAuthConfig());
  } catch (caught) {
    // The account is already gone and its sessions ended on the API; a cookie
    // left behind only names a dead session.
    reportError(caught, "account-delete-cookie");
  }
  redirect(deletedPath(restorableUntil));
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

/**
 * Email the 6-digit code an account with no password confirms with. `account` is the
 * one the page was opened for: nobody else is sent a code.
 */
export async function sendConfirmCodeAction(
  account: string
): Promise<ConfirmResult> {
  const session = await getSession();
  if (!session) return { ok: false, message: SIGN_IN_AGAIN };
  const wrongAccount = accountRefusal(
    account,
    session.userId,
    "No code was sent"
  );
  if (wrongAccount) return { ok: false, message: wrongAccount };
  try {
    await authSendConfirmIdentityCode({
      client: accountApiClient(session.accessToken),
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
 * stamps this session for ten minutes and the deletion can then go ahead. Only for the
 * account the page was opened for, so one person's proof never counts for another.
 */
export async function confirmItsYouAction(
  formData: FormData
): Promise<ConfirmResult> {
  const session = await getSession();
  if (!session) return { ok: false, message: SIGN_IN_AGAIN };
  const wrongAccount = accountRefusal(
    formData.get(ACCOUNT_FIELD),
    session.userId,
    "Nothing was confirmed"
  );
  if (wrongAccount) return { ok: false, message: wrongAccount };
  try {
    await authConfirmIdentityMe({
      body: {
        password: rawField(formData, "password"),
        email_code: field(formData, "email_code"),
        code: field(formData, "code"),
      },
      client: accountApiClient(session.accessToken),
    }).unwrap();
    return { ok: true };
  } catch (caught) {
    return confirmRefusal(caught);
  }
}
