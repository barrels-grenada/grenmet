import "server-only";

import { loadRolesOfPerson } from "@/lib/hr-staff-access";
import { loadGrantsOfPerson } from "@/lib/hr-staff-grants";
import type { StaffAccess } from "@/lib/staff-access-model";
import { staffAccess, staffGrants } from "@/lib/staff-access-model";

export interface PersonAccess {
  access: StaffAccess;
  /** The person's membership, when the signed-in person may change its roles. */
  membershipId: string | null;
  /** Why the organisation roles are not listed, or null when they are. */
  withoutGrants: "not-allowed" | "not-member" | "unavailable" | null;
}

const NOTHING: StaffAccess = { areas: [], held: [] };

/**
 * Everything the signed-in person may see and change of one person's roles: the
 * roles themselves for a superuser, and the organisation roles for an owner or admin
 * of the organisation. Null: neither could be read.
 */
export async function loadPersonAccess(
  accessToken: string,
  {
    departments = new Map<string, string>(),
    organisationId,
    superuser,
    userId,
  }: {
    departments?: ReadonlyMap<string, string>;
    organisationId: string;
    superuser: boolean;
    userId: string;
  }
): Promise<PersonAccess | null> {
  const [roles, grants] = await Promise.all([
    superuser ? loadRolesOfPerson(accessToken, userId) : null,
    loadGrantsOfPerson(accessToken, organisationId, userId),
  ]);
  if (roles && !roles.ok) {
    return null;
  }
  const own = roles
    ? staffAccess(
        roles.value.roles,
        roles.value.assignments,
        organisationId,
        departments
      )
    : NOTHING;
  let second = NOTHING;
  let membershipId: string | null = null;
  let withoutGrants: PersonAccess["withoutGrants"] = null;
  if (!grants.ok) {
    withoutGrants =
      grants.reason === "not-granted" ? "not-allowed" : "unavailable";
  } else if (grants.value.member) {
    membershipId = grants.value.membershipId;
    second = staffGrants(grants.value.bundles, grants.value.grants);
  } else {
    withoutGrants = "not-member";
  }
  if (!(roles || membershipId || withoutGrants === "not-member")) {
    return null;
  }
  return {
    access: {
      areas: [...own.areas, ...second.areas],
      held: [...own.held, ...second.held],
    },
    membershipId,
    withoutGrants,
  };
}
