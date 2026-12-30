import "server-only";

import type { StaffRecord, StaffSetup } from "@barrelsgd/api-client";
import {
  hrGetStaffSetup,
  hrGetStaffSetupStatus200Schema,
  hrOffboardStaff,
  hrOffboardStaffStatus200Schema,
  hrUpdateStaffSetup,
  hrUpdateStaffSetupStatus200Schema,
  staffInputSchema,
} from "@barrelsgd/api-client";
import { requestApiClient } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import type { HrLoad } from "@/lib/hr-load";
import { loadHr } from "@/lib/hr-load";
import type { StaffEditOutcome } from "@/lib/hr-staff-edit";
import { guarded } from "@/lib/hr-staff-edit";

/** The API gives at most this many accounts a call. */
const PAGE = 1000;

/**
 * Accounts that no organisation has yet (`GET /hr/setup/staff?unassigned=true`). They
 * belong to nobody, so the API shows them to superusers only.
 */
export function loadWaitingAccounts(
  accessToken: string
): Promise<HrLoad<StaffSetup[]>> {
  return loadHr("hr-staff-waiting", accessToken, async (client) => {
    const accounts: StaffSetup[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const page = hrGetStaffSetupStatus200Schema.parse(
        await hrGetStaffSetup({
          client,
          query: { limit: PAGE, offset, unassigned: true },
        }).unwrap()
      );
      accounts.push(...page);
      if (page.length < PAGE) {
        return accounts;
      }
    }
  });
}

/**
 * Save the supervisor and whether the work mailbox exists (`PUT /hr/setup/staff/{user_id}`).
 * Department and grade go back as they are stored, and everything else is left out, which
 * the API reads as "leave it". `version` is the one the page showed: an older page is refused.
 */
export function saveSupervisor(
  accessToken: string,
  organisationId: string,
  member: StaffRecord,
  change: { mailboxReady: boolean; supervisorId: string; version: string }
): Promise<StaffEditOutcome> {
  const parsed = staffInputSchema.safeParse({
    department_id: member.department_id,
    expected_version: change.version || null,
    grade_id: member.grade_id,
    mailbox_ready: change.mailboxReady,
    organisation_id: organisationId,
    supervisor_id: change.supervisorId || null,
  });
  if (!parsed.success) {
    return Promise.resolve({ ok: false, reason: "invalid" });
  }
  const body = parsed.data;
  return guarded(
    "hr-staff-supervisor",
    async () =>
      hrUpdateStaffSetupStatus200Schema.parse(
        await hrUpdateStaffSetup({
          body,
          client: await requestApiClient(getAuthConfig(), { accessToken }),
          path: { user_id: member.user_id },
        }).unwrap()
      ),
    "Saved."
  );
}

/**
 * End a person's staff access (`POST /hr/setup/staff/{user_id}/offboard`,
 * `hr.staff.offboard`): their staff card and roles end, their records stay.
 */
export function endStaffAccess(
  accessToken: string,
  userId: string
): Promise<StaffEditOutcome> {
  return guarded(
    "hr-staff-offboard",
    async () =>
      hrOffboardStaffStatus200Schema.parse(
        await hrOffboardStaff({
          client: await requestApiClient(getAuthConfig(), { accessToken }),
          path: { user_id: userId },
        }).unwrap()
      ),
    "Staff access ended. Their records stay. Check that their accounts in other systems, such as SURFACE and wis2box, are switched off too."
  );
}
