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
  | { message: string; ok: false };

const path = { site_key: CONTACT_SITE_KEY };

/** The open forms; `null` when this site takes no requests. Other failures throw. */
export async function loadRequestForms(
  apiUrl: string
): Promise<RequestFormsPublic | null> {
  try {
    return await requestsGetRequestForms({ baseURL: apiUrl, path }).unwrap();
  } catch (error) {
    if (error instanceof ResponseError && error.status === 404) {
      return null;
    }
    throw error;
  }
}

/**
 * Refusals the visitor can act on come back as a message. A fault is reported
 * first. A network failure is thrown to the caller.
 */
function refusal(
  error: unknown,
  notFound: string
): { message: string; ok: false } {
  if (!(error instanceof ResponseError)) {
    throw error;
  }
  const messages: Record<number, string> = {
    400: "Verification failed. Please try again.",
    404: notFound,
    422: "Please check your answers and try again.",
    429: "Too many tries. Please wait a minute and try again.",
  };
  const message = messages[error.status];
  if (message) {
    return { ok: false, message };
  }
  reportError(error, "mbia-requests-api");
  return {
    ok: false,
    message: "Something went wrong on our side. Please try again later.",
  };
}

export async function sendRequest(
  apiUrl: string,
  body: SenderRequestCreate
): Promise<RequestResult<SenderRequestReceived>> {
  try {
    const data = await requestsSendRequest({
      baseURL: apiUrl,
      path,
      body,
    }).unwrap();
    return { ok: true, data };
  } catch (error) {
    return refusal(error, "This form is not available right now.");
  }
}

/** The email and reference travel in the body, never in the address. */
export async function lookUpRequest(
  apiUrl: string,
  body: { email: string; reference: string; turnstile_token?: string }
): Promise<RequestResult<RequestStatusPublic>> {
  try {
    const data = await requestsLookUpRequestStatus({
      baseURL: apiUrl,
      path,
      body,
    }).unwrap();
    return { ok: true, data };
  } catch (error) {
    return refusal(error, "No request matches this reference and email.");
  }
}
