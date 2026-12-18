import type { MyMembershipPublic } from "@barrelsgd/api-client";

/** The membership for the organisation named in the address, by its slug. */
export function findMembership(
  memberships: readonly MyMembershipPublic[],
  slug: string
): MyMembershipPublic | null {
  const wanted = slug.toLowerCase();
  return (
    memberships.find(
      (m) =>
        m.status === "active" && m.organisation.slug.toLowerCase() === wanted
    ) ?? null
  );
}
