import "server-only";
import type {
  GradeSetup,
  OrganisationStaffRow,
  StaffRecord,
} from "@barrelsgd/api-client";
import {
  hrGetOrgStaffRecordStatus200Schema,
  hrGetSetupGradesStatus200Schema,
  hrListOrgStaffStatus200Schema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

const STAFF_PAGE_SIZE = 2000;

export type StaffLoad =
  | { ok: true; staff: OrganisationStaffRow[] }
  /** FastAPI refused: the person is not an HR administrator for this organisation. Expected, not reported. */
  | { ok: false; reason: "not-admin" }
  /** The organisation is not one the API will show this person. Same wording as a foreign slug. */
  | { ok: false; reason: "not-found" }
  /** Any other failure. Never shown as an empty list. */
  | { ok: false; reason: "unavailable" };

/**
 * The staff list for one organisation, read with the person's app token from
 * the organisation zone (`GET /hr/org/staff`). The API decides who may see it
 * (`hr.staff.read` through a live organisation-wide assignment in that
 * organisation); this app only shows what comes back.
 */
export async function loadOrganisationStaff(
  accessToken: string,
  organisationId: string
): Promise<StaffLoad> {
  try {
    // The API pages (max 2000 per call); read every page so callers keep the full list.
    const staff: OrganisationStaffRow[] = [];
    for (let offset = 0; ; offset += STAFF_PAGE_SIZE) {
      const page = await authApiFetch(
        getAuthConfig(),
        `/hr/org/staff?${new URLSearchParams({
          organisation_id: organisationId,
          limit: String(STAFF_PAGE_SIZE),
          offset: String(offset),
        })}`,
        {
          parse: (payload: unknown) =>
            hrListOrgStaffStatus200Schema.parse(payload),
        },
        { accessToken }
      );
      staff.push(...page);
      if (page.length < STAFF_PAGE_SIZE) {
        break;
      }
    }
    return { ok: true, staff };
  } catch (error) {
    if (isAuthApiError(error)) {
      if (error.status === 403) {
        return { ok: false, reason: "not-admin" };
      }
      if (error.status === 404) {
        return { ok: false, reason: "not-found" };
      }
    }
    reportError(error, "hr-staff");
    return { ok: false, reason: "unavailable" };
  }
}

export type StaffRecordLoad =
  | { ok: true; record: StaffRecord }
  /** FastAPI refused: no `hr.staff.read` in this organisation. Expected, not reported. */
  | { ok: false; reason: "not-admin" }
  /** No such person on this organisation's staff (the API gives a foreign id and an unknown id the same answer). Expected, not reported. */
  | { ok: false; reason: "not-found" }
  /** Any other failure. Never shown as an empty record. */
  | { ok: false; reason: "unavailable" };

/**
 * One staff record from the organisation zone (`GET /hr/org/staff/{userId}`).
 * The names of the department, grade and supervisor come back resolved, so the
 * page makes no second read. The organisation id is the one from the person's own
 * organisation list, never the URL slug.
 */
export async function loadStaffRecord(
  accessToken: string,
  organisationId: string,
  userId: string
): Promise<StaffRecordLoad> {
  try {
    const record = await authApiFetch(
      getAuthConfig(),
      `/hr/org/staff/${encodeURIComponent(userId)}?${new URLSearchParams({ organisation_id: organisationId })}`,
      {
        parse: (payload: unknown) =>
          hrGetOrgStaffRecordStatus200Schema.parse(payload),
      },
      { accessToken }
    );
    return { ok: true, record };
  } catch (error) {
    if (isAuthApiError(error)) {
      if (error.status === 403) {
        return { ok: false, reason: "not-admin" };
      }
      if (error.status === 404 || error.status === 422) {
        return { ok: false, reason: "not-found" };
      }
    }
    reportError(error, "hr-staff-record");
    return { ok: false, reason: "unavailable" };
  }
}

export type GradesLoad =
  | { ok: true; grades: GradeSetup[] }
  /** Same gate as the staff list (`hr.setup.manage`). Expected, not reported. */
  | { ok: false; reason: "not-admin" }
  /** The organisation is not one the API will show this person. Expected, not reported. */
  | { ok: false; reason: "not-found" }
  /** Any other failure. Never shown as an empty list. */
  | { ok: false; reason: "unavailable" };

/**
 * The grade definitions of one organisation, used to name a staff member's
 * grade on the detail page. Same API gate as `loadOrganisationStaff`; a failure
 * here must not hide the rest of the staff record.
 */
export async function loadOrganisationGrades(
  accessToken: string,
  organisationId: string
): Promise<GradesLoad> {
  try {
    const grades = await authApiFetch(
      getAuthConfig(),
      `/hr/setup/grades?${new URLSearchParams({ organisation_id: organisationId })}`,
      {
        parse: (payload: unknown) =>
          hrGetSetupGradesStatus200Schema.parse(payload),
      },
      { accessToken }
    );
    return { ok: true, grades };
  } catch (error) {
    if (isAuthApiError(error)) {
      if (error.status === 403) {
        return { ok: false, reason: "not-admin" };
      }
      if (error.status === 404) {
        return { ok: false, reason: "not-found" };
      }
    }
    reportError(error, "hr-staff-grades");
    return { ok: false, reason: "unavailable" };
  }
}
