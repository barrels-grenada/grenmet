"use server";

import { revalidatePath } from "next/cache";
import { loadMyPermissionKeys } from "@/lib/hr-access";
import type { PersonAccess } from "@/lib/hr-access-of-person";
import { loadPersonAccess } from "@/lib/hr-access-of-person";
import type { JobRolesOutcome } from "@/lib/hr-job-roles";
import { loadStaffRecord } from "@/lib/hr-staff";
import { endRole, giveRole } from "@/lib/hr-staff-access";
import { endGrant, giveGrant } from "@/lib/hr-staff-grants";
import type { JobRolesState } from "@/lib/job-roles-state";
import { writeWithCode } from "@/lib/job-roles-write";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { formText } from "@/lib/organisation-action";
import { requirePageSession } from "@/lib/page-session";
import type { AccessChanges } from "@/lib/staff-access-form";
import { MOST_CHANGES, parseAccessForm } from "@/lib/staff-access-form";

const NO_ACCESS = "You cannot change roles in this organisation.";
const OWN = "This is your own account. Another administrator must change it.";
const UNAVAILABLE = "We could not check this just now. Try again.";
const NOTHING = "Choose at least one role to give or take away.";
const TOO_MANY = `Change at most ${MOST_CHANGES} roles at a time.`;
const PENDING =
  "This person is waiting for approval. Approve their staff access first.";
const MOVED =
  "This person's department has changed since the page was opened. Check it and choose again.";
const CHANGED =
  "This person's roles have changed since the page was opened. Check them and choose again.";

/** Whether a department role is chosen for another department than the one shown. */
function departmentMoved(
  { give }: AccessChanges,
  data: FormData,
  departmentId: string | null
): boolean {
  return (
    give.some((gift) => gift.scope === "DEPARTMENT") &&
    (departmentId === null || formText(data, "department") !== departmentId)
  );
}

/** Whether every ticked change is still one the page would offer. */
function stillOffered(
  { give, grant, take, ungrant }: AccessChanges,
  { access }: PersonAccess
): boolean {
  const offered = new Set(
    access.areas.flatMap((area) =>
      area.roles.map((role) => `${role.kind}:${role.roleId}`)
    )
  );
  const removable = new Set(
    access.held
      .filter((item) => !item.fixed)
      .map((item) => `${item.kind}:${item.assignmentId}`)
  );
  return (
    give.every((gift) => offered.has(`role:${gift.roleId}`)) &&
    grant.every((gift) => offered.has(`grant:${gift.roleKey}`)) &&
    take.every((id) => removable.has(`role:${id}`)) &&
    ungrant.every((id) => removable.has(`grant:${id}`))
  );
}

/** The changes as writes, every removal first. */
function writesFor(
  accessToken: string,
  { give, grant, take, ungrant }: AccessChanges,
  person: {
    departmentId: string | null;
    membershipId: string;
    organisationId: string;
    userId: string;
  },
  ended: (others: number) => void
): (() => Promise<JobRolesOutcome<unknown>>)[] {
  const { membershipId, organisationId } = person;
  return [
    ...take.map((id) => () => endRole(accessToken, id)),
    ...ungrant.map((id) => async () => {
      const outcome = await endGrant(accessToken, organisationId, id);
      if (outcome.ok) {
        ended(outcome.value);
      }
      return outcome;
    }),
    ...give.map(
      (gift) => () =>
        giveRole(
          accessToken,
          {
            departmentId: person.departmentId,
            organisationId,
            userId: person.userId,
          },
          gift
        )
    ),
    ...grant.map(
      (gift) => () =>
        giveGrant(accessToken, { membershipId, organisationId }, gift)
    ),
  ];
}

/** The signed-in person and the one whose roles are changed, or why not. */
async function openPerson(
  orgSlug: string,
  userId: string,
  data: FormData
): Promise<
  | { refusal: string }
  | {
      accessToken: string;
      departmentId: string | null;
      organisationId: string;
      superuser: boolean;
      userId: string;
    }
> {
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/staff/${userId}/access`,
    data
  );
  if (refusal) {
    return { refusal };
  }
  const { accessToken } = session;
  const access = await resolveOrganisationAccess(accessToken, orgSlug);
  const mine = await loadMyPermissionKeys(accessToken);
  if (access.state !== "granted" || !mine.ok) {
    return { refusal: NO_ACCESS };
  }
  const organisationId = access.organisation.id;
  const record = await loadStaffRecord(accessToken, organisationId, userId);
  if (!record.ok) {
    return {
      refusal: record.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS,
    };
  }
  if (record.record.user_id === session.userId) {
    return { refusal: OWN };
  }
  if (record.record.registration_pending) {
    return { refusal: PENDING };
  }
  return {
    accessToken,
    departmentId: record.record.department_id ?? null,
    organisationId,
    superuser: mine.superuser === true,
    userId: record.record.user_id,
  };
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
  const opened = await openPerson(orgSlug, userId, data);
  if ("refusal" in opened) {
    return answer("error", opened.refusal);
  }
  const { accessToken, organisationId, superuser } = opened;
  const changes = parseAccessForm(data);
  const count = changes
    ? Object.values(changes).reduce((sum, list) => sum + list.length, 0)
    : 0;
  if (!changes || count === 0) {
    return answer("error", NOTHING);
  }
  if (count > MOST_CHANGES) {
    return answer("error", TOO_MANY);
  }
  // The form names the department it showed: nothing is written for another one.
  if (departmentMoved(changes, data, opened.departmentId)) {
    revalidatePath(`/${orgSlug}/staff`, "layout");
    return answer("error", MOVED);
  }
  const load = await loadPersonAccess(accessToken, {
    organisationId,
    superuser,
    userId: opened.userId,
  });
  if (!load) {
    return answer("error", NO_ACCESS);
  }
  const page = `/${orgSlug}/staff`;
  if (!stillOffered(changes, load)) {
    revalidatePath(page, "layout");
    return answer("error", CHANGED);
  }
  let others = 0;
  const writes = writesFor(
    accessToken,
    changes,
    {
      // Only used for a grant, which `stillOffered` allows with a membership alone.
      membershipId: load.membershipId ?? "",
      organisationId,
      departmentId: opened.departmentId,
      userId: opened.userId,
    },
    (ended) => {
      others += ended;
    }
  );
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
      `Saved ${done} ${done === 1 ? "change" : "changes"}.${
        others > 0
          ? ` ${others} ${others === 1 ? "role" : "roles"} that rested on a removed one ended too.`
          : ""
      }`
    );
  }
  return answer(
    "error",
    done > 0
      ? `Only ${done} of ${count} changes were saved. ${result.message}`
      : result.message
  );
}
