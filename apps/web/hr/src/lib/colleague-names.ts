import "server-only";

import { loadCoApproverChoices } from "@/lib/hr-co-approvers";
import { loadMyEmployment } from "@/lib/hr-me-employment";

/**
 * Names of the people in the person's own department, by user id. Empty when they cannot
 * be read: a list then says "a colleague".
 */
export async function loadColleagueNames(
  accessToken: string,
  organisationId: string,
  account: string
): Promise<Map<string, string>> {
  const load = await loadMyEmployment(accessToken, organisationId);
  const departmentId = load.ok && load.employment.department_id;
  if (!departmentId) {
    return new Map();
  }
  const colleagues = await loadCoApproverChoices(
    accessToken,
    departmentId,
    account
  );
  return new Map(
    colleagues.ok
      ? colleagues.choices.map(({ name, userId }) => [userId, name])
      : []
  );
}
