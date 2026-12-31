interface Membership {
  organisation: { id: string; slug: string };
}

/**
 * The organisation a weather desk opens in. GMS works in the GAA organisation, so
 * a person who belongs to several starts there; otherwise in the first one.
 */
export function startOrganisation(
  memberships: readonly Membership[]
): string | null {
  const gaa = memberships.find((m) => m.organisation.slug === "gaa");
  return (gaa ?? memberships[0])?.organisation.id ?? null;
}
