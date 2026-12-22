import type { MyMembershipPublic } from "@barrelsgd/api-client";

/** Both denials are 403. Only known API details identify which one it is. */
export function accessMessage(
  subject: "The ops log" | "The operations picture" | "Incidents",
  detail?: string
) {
  const plural = subject === "Incidents";
  const off = `${subject} ${plural ? "are" : "is"} not switched on for this organisation`;
  if (detail === "This organisation is not entitled to this app") {
    return `${off}.`;
  }
  if (
    detail === "Your roles in this organisation do not allow this" ||
    detail === "Your role in this organisation does not allow this"
  ) {
    return `Your role does not include ${subject.toLowerCase()}. Ask an administrator for access.`;
  }
  if (detail === "This organisation is suspended") {
    return "This organisation is suspended.";
  }
  return `${off}, or your role does not include ${plural ? "them" : "it"}.`;
}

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
