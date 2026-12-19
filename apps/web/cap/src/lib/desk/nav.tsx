import type { AdminNavGroup } from "@barrelsgd/admin-kit/lib/navigation";
import { filterNavigation } from "@barrelsgd/admin-kit/lib/navigation";
import {
  BellRing,
  ChartColumn,
  FilePlus,
  FileText,
  Globe,
  Grid3x3,
  History,
  LayoutDashboard,
  MapPin,
  Plug,
  Rss,
  Settings,
  Upload,
} from "lucide-react";
import type { Route } from "next";
import type { ReactNode } from "react";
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

/** Sidebar icon and phone tab-bar flag for each item, by href. */
const ITEM_LOOK: Record<string, { icon: ReactNode; tab?: true }> = {
  "/desk": { icon: <LayoutDashboard />, tab: true },
  "/desk/new": { icon: <FilePlus />, tab: true },
  "/desk/escalations": { icon: <BellRing />, tab: true },
  "/desk/areas": { icon: <MapPin /> },
  "/desk/audit": { icon: <History />, tab: true },
  "/desk/statistics": { icon: <ChartColumn /> },
  "/desk/feeds": { icon: <Rss /> },
  "/desk/integrations": { icon: <Plug /> },
  "/desk/settings": { icon: <Settings /> },
  "/desk/matrix": { icon: <Grid3x3 /> },
  "/desk/profiles": { icon: <FileText /> },
  "/desk/import": { icon: <Upload /> },
  "/": { icon: <Globe /> },
};

/** The menu items this account may see, in the same order. */
export function deskNavItems(
  permissions: DeskPermissions,
  items: readonly DeskNavItem[] = DESK_NAV_ITEMS
): DeskNavItem[] {
  return items.filter((item) => !item.need || item.need(permissions));
}

/**
 * The menu as admin-kit sidebar groups (ADR-0068). Every item carries its
 * href as `requires`; `filterNavigation` then keeps only the items this
 * account's permissions allow, and drops groups left empty. The Board stays
 * current on alert pages; it and the public hub otherwise match their own
 * path only.
 */
export function deskNavGroups(
  permissions: DeskPermissions,
  items: readonly DeskNavItem[] = DESK_NAV_ITEMS
): AdminNavGroup[] {
  const allowed = new Set<string>(
    deskNavItems(permissions, items).map((item) => item.href)
  );
  const groups: AdminNavGroup[] = GROUP_ORDER.map((id) => ({
    id,
    items: items
      .filter((item) => item.group === id)
      .map((item) => {
        const look = ITEM_LOOK[item.href];
        return {
          activeMatch:
            item.href === "/desk" || item.href === "/" ? "exact" : "prefix",
          ...(item.href === "/desk"
            ? { activePrefixes: ["/desk/alerts"] }
            : {}),
          icon: look?.icon,
          id: item.href,
          requires: item.href,
          ...(look?.tab ? { tab: true as const } : {}),
          title: item.label,
          url: item.href,
        };
      }),
    label: GROUP_LABELS[id],
  }));
  return filterNavigation(
    groups,
    (item) => item.requires !== undefined && allowed.has(item.requires)
  );
}
