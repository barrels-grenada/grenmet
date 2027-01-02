import type {
  MembershipGrantPublic,
  RoleBundlePublic,
  RolePublic,
  UserRoleAssignmentPublic,
} from "@barrelsgd/api-client";

/** Roles of the Barrels admin console are given and ended there, never here. */
const CONSOLE_PREFIX = "console-";
/** Comes with employment, so it is listed and not taken away here. */
const EMPLOYMENT_ROLE = "staff";
/** The API takes these for one department only. */
const DEPARTMENT_ONLY = new Set([
  "department-manager",
  "department-assistant-manager",
]);

const MANAGEMENT = /^(hr|department|workflow)-/u;
const WEATHER = /^(cap|eregister|gms|weather)/u;

/** The first rule that matches the name of a role wins. */
const AREAS: readonly [title: string, matches: (name: string) => boolean][] = [
  ["Apps", (name) => name.endsWith("-member")],
  [
    "HR and management",
    (name) =>
      name === EMPLOYMENT_ROLE ||
      name === "management" ||
      MANAGEMENT.test(name),
  ],
  ["Tickets", (name) => name.startsWith("staff-tickets-")],
  ["Weather and warnings", (name) => WEATHER.test(name)],
  ["Stores", (name) => name.startsWith("stores-")],
  ["Transport", (name) => name.startsWith("transport-")],
  ["Janitor", (name) => name.startsWith("janitorial-")],
  ["Events", (name) => name.startsWith("events-")],
];
const OTHER = "Other";

const ACRONYMS: Record<string, string> = {
  cap: "CAP",
  eregister: "eRegister",
  gms: "GMS",
  gmsdash: "GMS dashboard",
  hr: "HR",
  it: "IT",
  mbia: "MBIA",
  qc: "quality control",
};

/** `staff-tickets-it` reads "Staff tickets IT". */
export function roleTitle(name: string): string {
  const words = name
    .split("-")
    .map((word) => ACRONYMS[word] ?? word)
    .join(" ");
  return words.startsWith("eRegister")
    ? words
    : words.charAt(0).toUpperCase() + words.slice(1);
}

/** `grant`: an organisation role of the second store (`org.membership_grant`). */
export type AccessKind = "grant" | "role";

export interface OfferedRole {
  departmentOnly: boolean;
  description: string;
  kind: AccessKind;
  /** The role id, or the key of an organisation role. */
  roleId: string;
  title: string;
}

export interface HeldAccess {
  /** The assignment id, or the grant id. */
  assignmentId: string;
  description: string;
  /** Why it cannot be taken away on this page; null when it can. */
  fixed: string | null;
  kind: AccessKind;
  reach: string;
  title: string;
  /** ISO time, or null for no end date. */
  until: string | null;
  working: boolean;
}

export interface StaffAccess {
  areas: { roles: OfferedRole[]; title: string }[];
  held: HeldAccess[];
}

function reachOf(
  assignment: UserRoleAssignmentPublic,
  departments: ReadonlyMap<string, string>
): string {
  if (assignment.scope === "ALL") {
    return "All departments";
  }
  if (assignment.scope === "SELF") {
    return "Own records only";
  }
  const name = departments.get(assignment.department_id ?? "");
  return name ? `${name} department` : "One department";
}

function fixedReason(name: string | undefined): string | null {
  if (name === EMPLOYMENT_ROLE) {
    return "Comes with employment";
  }
  return name?.startsWith(CONSOLE_PREFIX) ? "Change in Barrels Admin" : null;
}

/** What one person holds in one organisation, and what can still be given there. */
export function staffAccess(
  roles: readonly RolePublic[],
  assignments: readonly UserRoleAssignmentPublic[],
  organisationId: string,
  departments: ReadonlyMap<string, string>
): StaffAccess {
  const byId = new Map(roles.map((role) => [role.id, role]));
  const here = assignments.filter(
    (item) => item.organisation_id === organisationId
  );
  const held = here
    .map((item) => {
      const role = byId.get(item.role_id);
      return {
        assignmentId: item.id,
        description: role?.description ?? "",
        fixed: fixedReason(role?.name),
        kind: "role" as const,
        reach: reachOf(item, departments),
        title: role ? roleTitle(role.name) : "A role that could not be named",
        until: item.effective_to ?? null,
        working: item.is_effective !== false,
      };
    })
    .sort((one, other) => one.title.localeCompare(other.title));
  const taken = new Set(here.map((item) => item.role_id));
  const offered = roles.filter(
    (role) => !(taken.has(role.id) || role.name.startsWith(CONSOLE_PREFIX))
  );
  const areaOf = (name: string) =>
    AREAS.find(([, matches]) => matches(name))?.[0] ?? OTHER;
  const areas = [...AREAS.map(([title]) => title), OTHER]
    .map((title) => ({
      title,
      roles: offered
        .filter((role) => areaOf(role.name) === title)
        .map((role) => ({
          departmentOnly: DEPARTMENT_ONLY.has(role.name),
          description: role.description ?? "",
          kind: "role" as const,
          roleId: role.id,
          title: roleTitle(role.name),
        }))
        .sort((one, other) => one.title.localeCompare(other.title)),
    }))
    .filter((area) => area.roles.length > 0);
  return { areas, held };
}

const PRODUCTS: Record<string, string> = {
  guarding: "Security shifts",
  tenancies: "Tenants",
  passes: "Visitor passes",
};

/** The same for the organisation roles a person holds and can be given. */
export function staffGrants(
  bundles: readonly RoleBundlePublic[],
  grants: readonly MembershipGrantPublic[]
): StaffAccess {
  const byKey = new Map(bundles.map((bundle) => [bundle.role_key, bundle]));
  const held = grants.map((grant) => {
    const bundle = byKey.get(grant.role_key);
    return {
      assignmentId: grant.id,
      description: bundle?.description ?? "",
      // A role no longer in the catalogue can still be ended: the API says by whom.
      fixed: bundle && !bundle.grantable ? "You cannot change this one" : null,
      kind: "grant" as const,
      reach: "Whole organisation",
      title: bundle?.label ?? grant.role_key,
      until: grant.expires_at ?? null,
      working: grant.active !== false,
    };
  });
  const taken = new Set(grants.map((grant) => grant.role_key));
  const areas = new Map<string, OfferedRole[]>();
  for (const bundle of bundles) {
    if (!bundle.grantable || taken.has(bundle.role_key)) {
      continue;
    }
    const title = PRODUCTS[bundle.product] ?? roleTitle(bundle.product);
    areas.set(title, [
      ...(areas.get(title) ?? []),
      {
        departmentOnly: false,
        description: bundle.description,
        kind: "grant",
        roleId: bundle.role_key,
        title: bundle.label,
      },
    ]);
  }
  return {
    held,
    areas: [...areas]
      .map(([title, roles]) => ({ title, roles }))
      .sort((one, other) => one.title.localeCompare(other.title)),
  };
}
