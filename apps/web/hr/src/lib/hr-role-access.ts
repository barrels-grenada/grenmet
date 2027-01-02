import "server-only";

import type { StaffRecord } from "@barrelsgd/api-client";
import { loadMyPermissionKeys, mayDo } from "@/lib/hr-access";
import { readPosition } from "@/lib/hr-staff-edit";
import { managesTeam } from "@/lib/hr-staff-grants";

/** Whether to link a staff record to the person's roles and access page. */
export async function offersRoleAccess(
  accessToken: string,
  organisationId: string
): Promise<boolean> {
  const mine = await loadMyPermissionKeys(accessToken);
  return (
    (mine.ok && mine.superuser === true) ||
    (await managesTeam(accessToken, organisationId))
  );
}

export async function employmentEdits(
  accessToken: string,
  organisationId: string,
  member: StaffRecord,
  /** The person signed in: nobody changes their own last day. */
  account: string
) {
  if (!member.employment_status) return;
  const access = await loadMyPermissionKeys(accessToken);
  if (!mayDo(access, "hr.employment.manage")) return;
  return {
    canEnd: member.user_id !== account && mayDo(access, "hr.employment.end"),
    position:
      member.grade_id || member.grade_label
        ? undefined
        : await readPosition(accessToken, organisationId, member.user_id),
  };
}
