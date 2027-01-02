import "server-only";

import { loadMyPermissionKeys } from "@/lib/hr-access";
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
