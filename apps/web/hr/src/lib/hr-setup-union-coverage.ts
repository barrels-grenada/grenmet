import "server-only";
import type { RosterRuleProfilePublic } from "@barrelsgd/api-client";
import {
  hrListRuleProfilesStatus200Schema,
  hrPutRuleProfileStatus200Schema,
  rosterRuleProfileUpdateSchema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

/**
 * Union coverage is sensitive personal data. Nothing here logs it, and
 * nothing here hands the caught error to Sentry: only a new error carrying the
 * area and the HTTP status goes out, so a response body with names or
 * coverage flags can never reach it.
 */
function reportSafely(error: unknown, area: string): void {
  const status =
    isAuthApiError(error) && typeof error.status === "number"
      ? error.status
      : "none";
  reportError(new Error(`${area} failed (status ${status})`), area);
}

export type WorkerTypeChoice = "SHIFT" | "NON_SHIFT" | null;

export type CoverageLoad =
  | { ok: true; profiles: RosterRuleProfilePublic[] }
  /** The API refused (needs `roster.rules.manage`). Expected, not reported. */
  | { ok: false; reason: "not-admin" }
  /** The department is not one the API will show. Expected, not reported. */
  | { ok: false; reason: "not-found" }
  | { ok: false; reason: "unavailable" };

/** One department's staff with union coverage (`GET /hr/rosters/departments/{id}/rule-profiles`). */
export async function loadUnionCoverage(
  accessToken: string,
  departmentId: string
): Promise<CoverageLoad> {
  try {
    const payload = await authApiFetch(
      getAuthConfig(),
      `/hr/rosters/departments/${encodeURIComponent(departmentId)}/rule-profiles`,
      {
        parse: (raw: unknown) => hrListRuleProfilesStatus200Schema.parse(raw),
      },
      { accessToken }
    );
    return { ok: true, profiles: payload.data };
  } catch (error) {
    if (isAuthApiError(error)) {
      if (error.status === 403) {
        return { ok: false, reason: "not-admin" };
      }
      if (error.status === 404) {
        return { ok: false, reason: "not-found" };
      }
    }
    reportSafely(error, "hr-union-coverage-read");
    return { ok: false, reason: "unavailable" };
  }
}

export type CoverageWrite =
  | { ok: true }
  /** 400, 403, 404 or 409 from the API. The form shows fixed wording, never the API's text. */
  | { ok: false; reason: "refused" }
  | { ok: false; reason: "invalid" }
  | { ok: false; reason: "unavailable" };

/** Set one person's coverage and worker type (`PUT /hr/rosters/employees/{id}/rule-profile`). */
export async function saveUnionCoverage(
  accessToken: string,
  userId: string,
  unionCovered: boolean,
  workerType: WorkerTypeChoice
): Promise<CoverageWrite> {
  const body = rosterRuleProfileUpdateSchema.safeParse({
    union_covered: unionCovered,
    worker_type: workerType,
  });
  if (!body.success) {
    return { ok: false, reason: "invalid" };
  }
  try {
    await authApiFetch(
      getAuthConfig(),
      `/hr/rosters/employees/${encodeURIComponent(userId)}/rule-profile`,
      {
        parse: (raw: unknown) => hrPutRuleProfileStatus200Schema.parse(raw),
      },
      { accessToken, method: "PUT", body: body.data }
    );
    return { ok: true };
  } catch (error) {
    if (isAuthApiError(error)) {
      if (error.status === 422) {
        return { ok: false, reason: "invalid" };
      }
      if ([400, 403, 404, 409].includes(error.status)) {
        return { ok: false, reason: "refused" };
      }
    }
    reportSafely(error, "hr-union-coverage-save");
    return { ok: false, reason: "unavailable" };
  }
}
