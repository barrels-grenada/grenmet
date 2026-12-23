import "server-only";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

export type HrLoad<T> =
  | { ok: true; value: T }
  /** FastAPI refused (403/404). Expected, not reported. */
  | { ok: false; reason: "not-granted" }
  /** Any other failure. Never shown as an empty list. */
  | { ok: false; reason: "unavailable" };

/** One GET with the person's token; `scope` names it in an error report. */
export async function readHr<T>(
  scope: string,
  path: string,
  query: Record<string, string>,
  parse: (payload: unknown) => T,
  accessToken: string
): Promise<HrLoad<T>> {
  try {
    const value = await authApiFetch(
      getAuthConfig(),
      `${path}?${new URLSearchParams(query)}`,
      { parse },
      { accessToken }
    );
    return { ok: true, value };
  } catch (error) {
    if (isAuthApiError(error) && [403, 404].includes(error.status)) {
      return { ok: false, reason: "not-granted" };
    }
    reportError(error, scope);
    return { ok: false, reason: "unavailable" };
  }
}
