import "server-only";

import { createClient, ResponseError } from "@barrelsgd/api-client";
import { getAuthApiBaseUrl, getAuthApiPrefix } from "@/lib/auth-config";
import { sessionAccessToken } from "@/lib/passkey-step-up";
import { reportError } from "@/lib/report-error";

const API_PREFIX = /\/api\/v1(?=\/|$)/u;
const SECONDS = /^\d+$/u;

export async function noticeClient() {
  const token = await sessionAccessToken();
  if (!token) return null;
  const client = createClient({
    baseURL: getAuthApiBaseUrl(),
    headers: { Authorization: `Bearer ${token}` },
    options: { cache: "no-store", redirect: "error" },
  });
  client.interceptors.request.use((request) => ({
    ...request,
    url: request.url.replace(API_PREFIX, getAuthApiPrefix()),
    signal: AbortSignal.timeout(10_000),
  }));
  return client;
}

function retryHint(header: string | null) {
  const value = header?.trim() ?? "";
  const seconds = SECONDS.test(value)
    ? Number(value)
    : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  if (!Number.isSafeInteger(seconds) || seconds <= 0) return "Try again later.";
  return `Try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`;
}

export const SIGN_IN = "Sign in again to send a notice.";

export function noticeFailure(error: unknown, operation: "load" | "send") {
  if (error instanceof ResponseError) {
    switch (error.status) {
      case 401:
        return SIGN_IN;
      case 403:
        return "You do not have permission to send notices in this organisation.";
      case 404:
        return "This group is no longer available. Reload to choose another.";
      case 429: {
        const hint = retryHint(error.headers.get("Retry-After"));
        return `Too many requests. ${hint}`;
      }
      case 400:
      case 422:
        return "Check the organisation, group and notice text and try again.";
      default:
        break;
    }
  }
  // A client error can carry the notice and bearer token.
  reportError(new Error(`Notice ${operation} failed`), "notifications");
  return operation === "load"
    ? "Could not load the list of recipients. Please try again."
    : "Delivery could not be confirmed. Check with a recipient before sending again.";
}
