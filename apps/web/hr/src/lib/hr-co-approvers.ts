import "server-only";

import { hrListDepartmentMembersStatus200Schema } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

/** Only what the picker shows: no employee number, grade or position. */
export interface CoApproverChoice {
  name: string;
  userId: string;
}

export type CoApproverLoad =
  | { ok: true; choices: CoApproverChoice[] }
  /** The API refused the list (403, 404). Expected, not reported; the form goes without co-approvers. */
  | { ok: false; reason: "not-granted" }
  /** Any other failure. Reported without names. */
  | { ok: false; reason: "unavailable" };

/**
 * Colleagues the person may name as co-approvers on their own leave request:
 * the active members of their own department
 * (`GET /hr/departments/{id}/members`). The API checks `roster.view` for that
 * department (the staff role's SELF scope covers the person's own department).
 * `departmentId` must come from the person's own employment read, never from a
 * form. The person themselves is left out.
 */
export async function loadCoApproverChoices(
  accessToken: string,
  departmentId: string,
  selfUserId: string
): Promise<CoApproverLoad> {
  try {
    const members = await authApiFetch(
      getAuthConfig(),
      `/hr/departments/${encodeURIComponent(departmentId)}/members`,
      {
        parse: (payload: unknown) =>
          hrListDepartmentMembersStatus200Schema.parse(payload),
      },
      { accessToken }
    );
    return {
      ok: true,
      choices: members.data
        .filter((member) => member.user_id !== selfUserId)
        .map((member) => ({
          name:
            member.full_name.trim() ||
            `${member.first_name} ${member.last_name}`.trim() ||
            member.username,
          userId: member.user_id,
        })),
    };
  } catch (error) {
    if (
      isAuthApiError(error) &&
      (error.status === 403 || error.status === 404)
    ) {
      return { ok: false, reason: "not-granted" };
    }
    reportError(error, "hr-co-approvers");
    return { ok: false, reason: "unavailable" };
  }
}
