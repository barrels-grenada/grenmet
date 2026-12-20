import "server-only";
import type {
  RosterRuleSetPublic,
  RosterRuleSetUpdate,
} from "@barrelsgd/api-client";
import {
  hrGetDepartmentRuleSetStatus200Schema,
  hrGetOrganisationRuleSetStatus200Schema,
  hrPutDepartmentRuleSetStatus200Schema,
  hrPutOrganisationRuleSetStatus200Schema,
  rosterRuleSetUpdateSchema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch, authApiFetchResponse } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { runWrite } from "@/lib/hr-setup-write";
import { reportError } from "@/lib/report-error";

export type RuleSetLoad =
  | { ok: true; rules: RosterRuleSetPublic }
  /** The API refused (needs `roster.rules.manage`). Expected, not reported. */
  | { ok: false; reason: "not-admin" }
  /** The organisation or department is not one the API will show. Expected, not reported. */
  | { ok: false; reason: "not-found" }
  | { ok: false; reason: "unavailable" };

async function readRules(
  path: string,
  accessToken: string,
  parse: (payload: unknown) => RosterRuleSetPublic,
  scope: string
): Promise<RuleSetLoad> {
  try {
    const rules = await authApiFetch(
      getAuthConfig(),
      path,
      { parse },
      { accessToken }
    );
    return { ok: true, rules };
  } catch (error) {
    if (isAuthApiError(error)) {
      if (error.status === 403) {
        return { ok: false, reason: "not-admin" };
      }
      if (error.status === 404) {
        return { ok: false, reason: "not-found" };
      }
    }
    reportError(error, scope);
    return { ok: false, reason: "unavailable" };
  }
}

/** The organisation's default roster rules (`GET /hr/rosters/organisations/{id}/rule-set`). */
export function loadOrganisationRuleSet(
  accessToken: string,
  organisationId: string
): Promise<RuleSetLoad> {
  return readRules(
    `/hr/rosters/organisations/${encodeURIComponent(organisationId)}/rule-set`,
    accessToken,
    (payload) => hrGetOrganisationRuleSetStatus200Schema.parse(payload),
    "hr-setup-roster-rules-org"
  );
}

/** The rules that apply to one department, with where they come from. */
export function loadDepartmentRuleSet(
  accessToken: string,
  departmentId: string
): Promise<RuleSetLoad> {
  return readRules(
    `/hr/rosters/departments/${encodeURIComponent(departmentId)}/rule-set`,
    accessToken,
    (payload) => hrGetDepartmentRuleSetStatus200Schema.parse(payload),
    "hr-setup-roster-rules-department"
  );
}

function validBody(body: RosterRuleSetUpdate): RosterRuleSetUpdate | undefined {
  const parsed = rosterRuleSetUpdateSchema.safeParse(body);
  return parsed.success ? parsed.data : undefined;
}

/** Save the organisation default (`PUT`, `roster.rules.manage` organisation-wide). */
export function saveOrganisationRuleSet(
  accessToken: string,
  organisationId: string,
  rules: RosterRuleSetUpdate
): Promise<WriteOutcome<RosterRuleSetPublic>> {
  const body = validBody(rules);
  if (!body) {
    return Promise.resolve({ ok: false, reason: "invalid" });
  }
  return runWrite("hr-setup-roster-rules-org-save", () =>
    authApiFetch(
      getAuthConfig(),
      `/hr/rosters/organisations/${encodeURIComponent(organisationId)}/rule-set`,
      {
        parse: (payload: unknown) =>
          hrPutOrganisationRuleSetStatus200Schema.parse(payload),
      },
      { accessToken, method: "PUT", body }
    )
  );
}

/** Give one department its own rules (`PUT`). */
export function saveDepartmentRuleSet(
  accessToken: string,
  departmentId: string,
  rules: RosterRuleSetUpdate
): Promise<WriteOutcome<RosterRuleSetPublic>> {
  const body = validBody(rules);
  if (!body) {
    return Promise.resolve({ ok: false, reason: "invalid" });
  }
  return runWrite("hr-setup-roster-rules-department-save", () =>
    authApiFetch(
      getAuthConfig(),
      `/hr/rosters/departments/${encodeURIComponent(departmentId)}/rule-set`,
      {
        parse: (payload: unknown) =>
          hrPutDepartmentRuleSetStatus200Schema.parse(payload),
      },
      { accessToken, method: "PUT", body }
    )
  );
}

/** Return a department to the organisation's rules (`DELETE`, answers 204). */
export function clearDepartmentRuleSet(
  accessToken: string,
  departmentId: string
): Promise<WriteOutcome<true>> {
  return runWrite("hr-setup-roster-rules-department-clear", async () => {
    await authApiFetchResponse(
      getAuthConfig(),
      `/hr/rosters/departments/${encodeURIComponent(departmentId)}/rule-set`,
      { accessToken, method: "DELETE" }
    );
    return true as const;
  });
}
