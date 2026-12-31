import "server-only";
import type { ClientInstance } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch, requestApiClient } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

export type HrLoad<T> =
  | { ok: true; value: T }
  /** FastAPI refused (403/404). Expected, not reported. */
  | { ok: false; reason: "not-granted" }
  /** Any other failure. Never shown as an empty list. */
  | { ok: false; reason: "unavailable" };

async function settle<T>(
  scope: string,
  read: () => Promise<T>
): Promise<HrLoad<T>> {
  try {
    return { ok: true, value: await read() };
  } catch (error) {
    if (isAuthApiError(error) && [403, 404].includes(error.status)) {
      return { ok: false, reason: "not-granted" };
    }
    reportError(error, scope);
    return { ok: false, reason: "unavailable" };
  }
}

/** One GET with the person's token; `scope` names it in an error report. */
export function readHr<T>(
  scope: string,
  path: string,
  query: Record<string, string>,
  parse: (payload: unknown) => T,
  accessToken: string
): Promise<HrLoad<T>> {
  return settle(scope, () =>
    authApiFetch(
      getAuthConfig(),
      `${path}?${new URLSearchParams(query)}`,
      { parse },
      { accessToken }
    )
  );
}

/**
 * One generated read operation with the person's token: `read` gets a client
 * made for this request only. New reads use this instead of `readHr`, so the
 * API's address and parameters are checked by types.
 */
export function loadHr<T>(
  scope: string,
  accessToken: string,
  read: (client: ClientInstance) => Promise<T>
): Promise<HrLoad<T>> {
  return settle(scope, async () =>
    read(await requestApiClient(getAuthConfig(), { accessToken }))
  );
}
