import "server-only";
import type { DepartmentSetup } from "@barrelsgd/api-client";
import {
  departmentCreateSchema,
  hrCreateDepartmentStatus201Schema,
  hrGetSetupDepartmentsStatus200Schema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

export type DepartmentsLoad =
  | { ok: true; departments: DepartmentSetup[] }
  /** FastAPI refused: not an HR administrator here. Expected, not reported. */
  | { ok: false; reason: "not-admin" }
  /** The organisation is not one the API will show this person. Same wording as a foreign slug. */
  | { ok: false; reason: "not-found" }
  /** Any other failure. Never shown as an empty list. */
  | { ok: false; reason: "unavailable" };

/**
 * The departments of one organisation for HR setup (`hr.setup.manage` in that
 * organisation, decided by the API).
 */
export async function loadSetupDepartments(
  accessToken: string,
  organisationId: string
): Promise<DepartmentsLoad> {
  try {
    const departments = await authApiFetch(
      getAuthConfig(),
      `/hr/setup/departments?${new URLSearchParams({ organisation_id: organisationId })}`,
      {
        parse: (payload: unknown) =>
          hrGetSetupDepartmentsStatus200Schema.parse(payload),
      },
      { accessToken }
    );
    return { ok: true, departments };
  } catch (error) {
    if (isAuthApiError(error)) {
      if (error.status === 403) {
        return { ok: false, reason: "not-admin" };
      }
      if (error.status === 404) {
        return { ok: false, reason: "not-found" };
      }
    }
    reportError(error, "hr-setup-departments");
    return { ok: false, reason: "unavailable" };
  }
}

export type DepartmentAddOutcome =
  | { ok: true; name: string }
  /** The API refused with a reason the person can act on (400, 403). Expected, not reported. */
  | { ok: false; reason: "refused"; message: string }
  /** The typed name cannot make a valid department code. */
  | { ok: false; reason: "invalid" }
  | { ok: false; reason: "unavailable" };

/** A department code from its name: lower-case letters, digits, `-` and `_`. */
export function departmentCode(orgSlug: string, name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  // The id is a global primary key: the organisation slug keeps two
  // organisations' "Operations" apart.
  return base ? `${orgSlug}-${base}`.slice(0, 100) : "";
}

/**
 * Create a department in one organisation (`POST /hr/departments`, key
 * `hr.departments.manage`, checked by the API). The code is made from the name
 * here; the organisation is the one the slug check already approved.
 */
export async function addDepartment(
  accessToken: string,
  organisationId: string,
  orgSlug: string,
  name: string
): Promise<DepartmentAddOutcome> {
  const parsed = departmentCreateSchema.safeParse({
    id: departmentCode(orgSlug, name),
    name,
    organisation_id: organisationId,
  });
  if (!(parsed.success && parsed.data.id)) {
    return { ok: false, reason: "invalid" };
  }
  try {
    const created = await authApiFetch(
      getAuthConfig(),
      "/hr/departments",
      {
        parse: (payload: unknown) =>
          hrCreateDepartmentStatus201Schema.parse(payload),
      },
      { accessToken, method: "POST", body: parsed.data }
    );
    return { ok: true, name: created.name };
  } catch (error) {
    if (isAuthApiError(error)) {
      if (error.status === 422) {
        return { ok: false, reason: "invalid" };
      }
      if ([400, 403, 404, 409].includes(error.status)) {
        return { ok: false, reason: "refused", message: error.detail };
      }
    }
    reportError(error, "hr-setup-department-add");
    return { ok: false, reason: "unavailable" };
  }
}
