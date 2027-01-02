"use server";

import { revalidatePath } from "next/cache";
import { loadMyPermissionKeys } from "@/lib/hr-access";
import type { JobRolesOutcome } from "@/lib/hr-job-roles";
import { loadStaffRecord } from "@/lib/hr-staff";
import type { RolesOfPerson } from "@/lib/hr-staff-access";
import { endRole, giveRole, loadRolesOfPerson } from "@/lib/hr-staff-access";
import type { JobRolesState } from "@/lib/job-roles-state";
import { writeWithCode } from "@/lib/job-roles-write";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requirePageSession } from "@/lib/page-session";
import type { AccessChanges } from "@/lib/staff-access-form";
import { MOST_CHANGES, parseAccessForm } from "@/lib/staff-access-form";
import { staffAccess } from "@/lib/staff-access-model";

const NO_ACCESS = "You cannot change roles in this organisation.";
const OWN = "This is your own account. Another administrator must change it.";
const UNAVAILABLE = "We could not check this just now. Try again.";
const NOTHING = "Choose at least one role to give or take away.";
const TOO_MANY = `Change at most ${MOST_CHANGES} roles at a time.`;
const CHANGED =
  "This person's roles have changed since the page was opened. Check them and choose again.";

/** Whether every ticked change is still one the page would offer. */
function stillOffered(
  { give, take }: AccessChanges,
  { assignments, roles }: RolesOfPerson,
  organisationId: string
): boolean {
  const now = staffAccess(roles, assignments, organisationId, new Map());
  const offered = new Set(
    now.areas.flatMap((area) => area.roles.map((role) => role.roleId))
  );
  const removable = new Set(
    now.held.filter((item) => !item.fixed).map((item) => item.assignmentId)
  );
  return (
    give.every((gift) => offered.has(gift.roleId)) &&
    take.every((id) => removable.has(id))
  );
}

/**
 * Give and take away the chosen roles of one person. The person must be on this
 * organisation's staff, and every role one the page would offer now. Roles are
 * ended first, so a save that stops half way leaves less access, not more.
 */
export async function changeAccessAction(
  orgSlug: string,
  userId: string,
  previous: JobRolesState,
  data: FormData
): Promise<JobRolesState> {
  const answer = (
    status: "done" | "error",
    message: string
  ): JobRolesState => ({
    attempt: previous.attempt + 1,
    message,
    status,
  });
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/staff/${userId}/access`,
    data
  );
  if (refusal) {
    return answer("error", refusal);
  }
  const { accessToken } = session;
  const access = await resolveOrganisationAccess(accessToken, orgSlug);
  const mine = await loadMyPermissionKeys(accessToken);
  if (access.state !== "granted" || !(mine.ok && mine.superuser)) {
    return answer("error", NO_ACCESS);
  }
  const organisationId = access.organisation.id;
  const record = await loadStaffRecord(accessToken, organisationId, userId);
  if (!record.ok) {
    return answer(
      "error",
      record.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS
    );
  }
  if (record.record.user_id === session.userId) {
    return answer("error", OWN);
  }
  const changes = parseAccessForm(data);
  const count = changes ? changes.give.length + changes.take.length : 0;
  if (!changes || count === 0) {
    return answer("error", NOTHING);
  }
  if (count > MOST_CHANGES) {
    return answer("error", TOO_MANY);
  }
  const load = await loadRolesOfPerson(accessToken, record.record.user_id);
  if (!load.ok) {
    return answer("error", UNAVAILABLE);
  }
  const page = `/${orgSlug}/staff`;
  if (!stillOffered(changes, load.value, organisationId)) {
    revalidatePath(page, "layout");
    return answer("error", CHANGED);
  }
  const person = { organisationId, userId: record.record.user_id };
  const writes = [
    ...changes.take.map((id) => () => endRole(accessToken, id)),
    ...changes.give.map((gift) => () => giveRole(accessToken, person, gift)),
  ];
  let done = 0;
  const result = await writeWithCode(
    accessToken,
    data,
    "role",
    async (): Promise<JobRolesOutcome<number>> => {
      for (const write of writes) {
        const outcome = await write();
        if (!outcome.ok) {
          return outcome;
        }
        done += 1;
      }
      return { ok: true, value: done };
    }
  );
  if (done > 0 || result.ok || result.stale) {
    revalidatePath(page, "layout");
  }
  if (result.ok) {
    return answer(
      "done",
      `Saved ${done} ${done === 1 ? "change" : "changes"}.`
    );
  }
  return answer(
    "error",
    done > 0
      ? `Only ${done} of ${count} changes were saved. ${result.message}`
      : result.message
  );
}
