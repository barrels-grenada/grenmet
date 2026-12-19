import type { StaffNavGroup } from "@barrelsgd/gms/staff-nav";
import type { Route } from "next";
import type { DeskPermissions } from "./permissions";

export type DeskNavGroupId =
  | "warnings"
  | "library"
  | "records"
  | "admin"
  | "public";

const GROUP_ORDER: readonly DeskNavGroupId[] = [
  "warnings",
  "library",
  "records",
  "admin",
  "public",
];

const GROUP_LABELS: Record<DeskNavGroupId, string> = {
  admin: "Administration",
  library: "Library",
  public: "Public",
  records: "Records",
  warnings: "Warnings",
};

export interface DeskNavItem {
  /** Sidebar group; items of one group stay together, in list order. */
  group: DeskNavGroupId;
  href: Route;
  label: string;
  /** Shown only when this returns true; no entry means every signed-in staff member. */
  need?: (permissions: DeskPermissions) => boolean;
}

/**
 * The desk's menu, in display order. Display only: every page and FastAPI
 * still check their own permissions.
 */
export const DESK_NAV_ITEMS: readonly DeskNavItem[] = [
  { group: "warnings", href: "/desk", label: "Board" },
  {
    group: "warnings",
    href: "/desk/new",
    label: "New warning",
    need: (p) => p.create,
  },
  {
    group: "warnings",
    href: "/desk/escalations",
    label: "GMS alerts",
    need: (p) => p.escalate,
  },
  {
    group: "library",
    href: "/desk/areas",
    label: "Areas",
    need: (p) => p.read,
  },
  {
    group: "records",
    href: "/desk/audit",
    label: "Audit",
    need: (p) => p.read,
  },
  {
    group: "records",
    href: "/desk/statistics",
    label: "Statistics",
    need: (p) => p.read,
  },
  {
    group: "admin",
    href: "/desk/feeds",
    label: "Feeds",
    need: (p) => p.feedsManage,
  },
  {
    group: "admin",
    href: "/desk/integrations",
    label: "Integrations",
    need: (p) => p.integrationsRead,
  },
  {
    group: "admin",
    href: "/desk/settings",
    label: "Settings",
    need: (p) => p.settingsManage,
  },
  { group: "library", href: "/desk/matrix", label: "Impact matrix" },
  { group: "library", href: "/desk/profiles", label: "Hazard profiles" },
  {
    group: "warnings",
    href: "/desk/import",
    label: "Import",
    need: (p) => p.importAlert,
  },
  { group: "public", href: "/", label: "Public alerts" },
];

/** The menu items this account may see, in the same order. */
export function deskNavItems(
  permissions: DeskPermissions,
  items: readonly DeskNavItem[] = DESK_NAV_ITEMS
): DeskNavItem[] {
  return items.filter((item) => !item.need || item.need(permissions));
}

/**
 * The menu as shell sidebar groups. Ids are the hrefs; the Board and the
 * public hub match their own path only.
 */
export function deskNavGroups(
  permissions: DeskPermissions,
  items: readonly DeskNavItem[] = DESK_NAV_ITEMS
): StaffNavGroup[] {
  const visible = deskNavItems(permissions, items);
  return GROUP_ORDER.map((id) => ({
    id,
    items: visible
      .filter((item) => item.group === id)
      .map((item) => ({
        exact: item.href === "/desk" || item.href === "/",
        href: item.href,
        id: item.href,
        title: item.label,
      })),
    label: GROUP_LABELS[id],
  })).filter((group) => group.items.length > 0);
}
