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
  | {
      checkAirports?: true;
      dateField?: string;
      invalidBody?: true;
      message: string;
      ok: false;
      unconfirmed?: true;
    };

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
const AIRPORT_REFUSALS = new Set([
  "Choose one of the airports",
  "This form does not ask for an airport",
]);
const DATE_REFUSAL =
  /^(lost_on|visited_on|travel_date|flight_date|start_date|end_date) must be today or in the (?:past|coming) year$/u;

function isBusy(error: ResponseError): boolean {
  const { detail } = (error.data ?? {}) as { detail?: unknown };
  return error.status === 503 && detail === BUSY;
}

function validationRefusal(
  data: unknown,
  message: string
): RequestResult<never> {
  const { detail, errors } = (data ?? {}) as {
    detail?: unknown;
    errors?: unknown;
  };
  if (Array.isArray(errors)) {
    return { ok: false, message, invalidBody: true };
  }
  if (typeof detail === "string") {
    if (AIRPORT_REFUSALS.has(detail)) {
      return { ok: false, message, checkAirports: true };
    }
    const dateField = DATE_REFUSAL.exec(detail)?.[1];
    if (dateField) return { ok: false, message, dateField };
  }
  return { ok: false, message };
}

/**
 * Refusals the visitor can act on come back as a message. A fault is reported
 * first. A network failure is thrown to the caller.
 */
function refusal(
  error: unknown,
  notFound: string,
  sendingRequest: boolean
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
    return error.status === 422 && sendingRequest
      ? validationRefusal(error.data, message)
      : { ok: false, message };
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
  messages: { sendingRequest?: boolean; notFound: string; slow: string }
): Promise<RequestResult<Data>> {
  const signal = AbortSignal.timeout(TIME_LIMIT_MS);
  try {
    return { ok: true, data: await call(signal) };
  } catch (error) {
    if (signal.aborted) {
      return { ok: false, message: messages.slow, unconfirmed: true };
    }
    return refusal(error, messages.notFound, messages.sendingRequest ?? false);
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
      sendingRequest: true,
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
