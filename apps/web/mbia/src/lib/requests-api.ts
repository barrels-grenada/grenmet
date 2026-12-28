import type {
  RequestFormsPublic,
  RequestStatusPublic,
  SenderRequestCreate,
  SenderRequestReceived,
} from "@barrelsgd/api-client";
import {
  ResponseError,
  requestsGetRequestForms,
  requestsLookUpRequestStatus,
  requestsSendRequest,
} from "@barrelsgd/api-client";
import { CONTACT_SITE_KEY } from "@/lib/contact";
import { reportError } from "@/lib/report-error";

export type RequestResult<Data> =
  | { data: Data; ok: true }
  | { checkAirports?: true; message: string; ok: false; unconfirmed?: true };

const path = { site_key: CONTACT_SITE_KEY };

/** Longer than the server waits for the bot check, short enough to try again. */
const TIME_LIMIT_MS = 15_000;

/** The open forms; `null` when this site takes no requests. Other failures throw. */
export async function loadRequestForms(
  apiUrl: string
): Promise<RequestFormsPublic | null> {
  try {
    return await requestsGetRequestForms({
      baseURL: apiUrl,
      options: { cache: "no-store" },
      path,
      signal: AbortSignal.timeout(TIME_LIMIT_MS),
    }).unwrap();
  } catch (error) {
    if (error instanceof ResponseError && error.status === 404) {
      return null;
    }
    throw error;
  }
}

/** The API's own words when too many people send at once (`SendingBusyError`). */
const BUSY = "The form is busy. Please try again in a minute.";

function isBusy(error: ResponseError): boolean {
  const { detail } = (error.data ?? {}) as { detail?: unknown };
  return error.status === 503 && detail === BUSY;
}

/**
 * Refusals the visitor can act on come back as a message. A fault is reported
 * first. A network failure is thrown to the caller.
 */
function refusal(
  error: unknown,
  notFound: string,
  checkAirports: boolean
): RequestResult<never> {
  if (!(error instanceof ResponseError)) {
    throw error;
  }
  const messages: Record<number, string> = {
    400: "Verification failed. Please try again.",
    404: notFound,
    409: "This form was already sent. Reload the page to send another one.",
    422: "Please check your answers and try again.",
    429: "Too many tries from this connection. Please try again later.",
  };
  const message = isBusy(error) ? BUSY : messages[error.status];
  if (message) {
    const { detail, errors } = (error.data ?? {}) as {
      detail?: unknown;
      errors?: unknown;
    };
    // A validation error in the body parser precedes the submission lock.
    if (
      error.status === 422 &&
      checkAirports &&
      typeof detail === "string" &&
      errors === undefined
    ) {
      return { ok: false, message, checkAirports: true };
    }
    return { ok: false, message };
  }
  reportError(error, "mbia-requests-api");
  return {
    ok: false,
    message: "Something went wrong on our side. Please try again later.",
    unconfirmed: true,
  };
}

/** Runs one call under the time limit; a refusal and a limit reached are answers. */
async function ask<Data>(
  call: (signal: AbortSignal) => Promise<Data>,
  messages: { checkAirports?: boolean; notFound: string; slow: string }
): Promise<RequestResult<Data>> {
  const signal = AbortSignal.timeout(TIME_LIMIT_MS);
  try {
    return { ok: true, data: await call(signal) };
  } catch (error) {
    if (signal.aborted) {
      return { ok: false, message: messages.slow, unconfirmed: true };
    }
    return refusal(error, messages.notFound, messages.checkAirports ?? false);
  }
}

export function sendRequest(
  apiUrl: string,
  body: SenderRequestCreate
): Promise<RequestResult<SenderRequestReceived>> {
  return ask(
    (signal) =>
      requestsSendRequest({ baseURL: apiUrl, path, body, signal }).unwrap(),
    {
      checkAirports: true,
      notFound: "This form is not available right now.",
      slow: "This is taking too long.",
    }
  );
}

/** The email and reference travel in the body, never in the address. */
export function lookUpRequest(
  apiUrl: string,
  body: { email: string; reference: string; turnstile_token?: string }
): Promise<RequestResult<RequestStatusPublic>> {
  return ask(
    (signal) =>
      requestsLookUpRequestStatus({
        baseURL: apiUrl,
        path,
        body,
        signal,
      }).unwrap(),
    {
      notFound: "No request matches this reference and email.",
      slow: "This is taking too long. Please try again.",
    }
  );
}
