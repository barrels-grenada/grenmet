import "server-only";

import type {
  ClientInstance,
  MembershipGrantPublic,
  RoleBundlePublic,
} from "@barrelsgd/api-client";
import {
  organisationsGrantMemberRole,
  organisationsGrantMemberRoleBodySchema,
  organisationsListMemberGrants,
  organisationsListMemberGrantsStatus200Schema,
  organisationsListMembers,
  organisationsListMembersStatus200Schema,
  organisationsListRoleBundles,
  organisationsListRoleBundlesStatus200Schema,
  organisationsMyTeamCapabilities,
  organisationsMyTeamCapabilitiesStatus200Schema,
  organisationsRevokeMemberGrant,
  organisationsRevokeMemberGrantStatus200Schema,
} from "@barrelsgd/api-client";
import type { JobRolesOutcome } from "@/lib/hr-job-roles";
import type { HrLoad } from "@/lib/hr-load";
import { loadHr } from "@/lib/hr-load";
import { sendAccess } from "@/lib/hr-staff-access";
import type { GrantGift } from "@/lib/staff-access-form";

const PAGE_SIZE = 100;

const inOrganisation = (organisationId: string) => ({
  "X-Barrels-Organisation": organisationId,
});

export type GrantsOfPerson =
  | {
      member: true;
      membershipId: string;
      bundles: RoleBundlePublic[];
      grants: MembershipGrantPublic[];
    }
  /** Not in the organisation's team, so there is nothing to give a role to. */
  | { member: false };

/** Whether the signed-in person is an owner or admin of the organisation. */
export async function managesTeam(
  accessToken: string,
  organisationId: string
): Promise<boolean> {
  const load = await loadHr("hr-staff-team", accessToken, async (client) =>
    organisationsMyTeamCapabilitiesStatus200Schema.parse(
      await organisationsMyTeamCapabilities({
        client,
        headers: inOrganisation(organisationId),
      }).unwrap()
    )
  );
  return load.ok && load.value.is_admin_or_owner;
}

async function membershipOf(
  client: ClientInstance,
  organisationId: string,
  userId: string
): Promise<string | null> {
  for (let page = 1; ; page += 1) {
    const read = organisationsListMembersStatus200Schema.parse(
      await organisationsListMembers({
        client,
        headers: inOrganisation(organisationId),
        path: { organisation_id: organisationId },
        query: { page, size: PAGE_SIZE },
      }).unwrap()
    );
    const found = read.data.find((member) => member.user_id === userId);
    if (found) {
      return found.membership_id;
    }
    if (read.data.length === 0 || page * PAGE_SIZE >= read.count) {
      return null;
    }
  }
}

/**
 * One person's organisation roles. Only an owner or admin of the organisation may
 * read who is in it, so anybody else gets `not-granted`.
 */
export function loadGrantsOfPerson(
  accessToken: string,
  organisationId: string,
  userId: string
): Promise<HrLoad<GrantsOfPerson>> {
  return loadHr("hr-staff-grants", accessToken, async (client) => {
    const membershipId = await membershipOf(client, organisationId, userId);
    if (!membershipId) {
      return { member: false as const };
    }
    const headers = inOrganisation(organisationId);
    const [bundles, grants] = await Promise.all([
      organisationsListRoleBundles({ client, headers }).unwrap(),
      organisationsListMemberGrants({
        client,
        headers,
        path: { membership_id: membershipId },
      }).unwrap(),
    ]);
    return {
      member: true as const,
      membershipId,
      bundles: organisationsListRoleBundlesStatus200Schema.parse(bundles),
      grants: organisationsListMemberGrantsStatus200Schema.parse(grants),
    };
  });
}

export async function giveGrant(
  accessToken: string,
  person: { membershipId: string; organisationId: string },
  { roleKey, until }: GrantGift
): Promise<JobRolesOutcome<unknown>> {
  const body = organisationsGrantMemberRoleBodySchema.safeParse({
    expires_at: until,
    role_key: roleKey,
  });
  if (!body.success) {
    return { ok: false, reason: "invalid" };
  }
  return await sendAccess("hr-staff-grant-give", accessToken, (client) =>
    organisationsGrantMemberRole({
      body: body.data,
      client,
      headers: inOrganisation(person.organisationId),
      path: { membership_id: person.membershipId },
    }).unwrap()
  );
}

/** The number of other roles that ended with this one, because they rested on it. */
export function endGrant(
  accessToken: string,
  organisationId: string,
  grantId: string
): Promise<JobRolesOutcome<number>> {
  return sendAccess("hr-staff-grant-end", accessToken, async (client) => {
    const ended = organisationsRevokeMemberGrantStatus200Schema.parse(
      await organisationsRevokeMemberGrant({
        client,
        headers: inOrganisation(organisationId),
        path: { grant_id: grantId },
      }).unwrap()
    );
    return ended.cascaded_revocations;
  });
}
