// Which console key opens which section (ADR-0070). Display and page-level checks
// only: FastAPI re-checks its own key on every call, so this never grants anything.

/** The key that lets a person into the console at all (ADR-0070 section 1). */
export const CONSOLE_ACCESS_KEY = "app.barrels-admin.access";

/** Platform health on the overview (API liveness and database readiness). */
export const HEALTH_KEY = "platform.health.read";

/** `any`: every console person. `superuser`: superusers only. Otherwise one key. */
export type SectionAccess = "any" | "superuser" | (string & {});

export interface ConsoleHolder {
  readonly isSuperuser: boolean;
  readonly keys: readonly string[];
}

export function canOpen(holder: ConsoleHolder, access: SectionAccess): boolean {
  if (holder.isSuperuser) return true;
  if (access === "superuser") return false;
  if (access === "any") return true;
  return holder.keys.includes(access);
}

/** Longest section prefix first, so `/bookings/listings` never falls back to a shorter one. */
const SECTION_ACCESS: readonly (readonly [string, SectionAccess])[] = [
  ["/organisations", "superuser"],
  ["/moderation", "superuser"],
  ["/bookings/listings", "bookings.listing.approve"],
  ["/audit", "audit.entries.read"],
  ["/people", "user.read.all"],
  ["/mailing-lists", "subscriptions.read"],
  ["/roles", "superuser"],
  ["/access-reviews", "superuser"],
  ["/invoices", "billing.manage"],
  ["/receivables", "billing.manage"],
  ["/customers", "billing.manage"],
  ["/payments", "superuser"],
  ["/flags", "feature_flags.manage"],
  ["/devices", "organisations.push_agents.read"],
  ["/superusers", "superuser"],
];

/** The access a path needs. An unlisted path (the overview) is open to any console person. */
export function accessForPath(path: string): SectionAccess {
  // Only the list accepts readers. Creation, details and actions use the prefix gate.
  if (path === "/organisations") return "organisations.platform.read";

  const match = SECTION_ACCESS.find(
    ([prefix]) => path === prefix || path.startsWith(`${prefix}/`)
  );
  return match ? match[1] : "any";
}
