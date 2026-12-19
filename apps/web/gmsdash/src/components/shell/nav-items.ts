import type { StaffNavGroup, StaffNavItem } from "@barrelsgd/gms/staff-nav";
import { isStaffNavItemActive } from "@barrelsgd/gms/staff-nav";

export type NavItem = StaffNavItem;
export type NavGroup = StaffNavGroup;

/**
 * The signed-in sidebar. Lists the pages that exist; later slices add
 * Now, Models and Satellite groups here (GMS Pro spec).
 */
export const NAV_GROUPS: readonly NavGroup[] = [
  {
    id: "dashboard",
    label: "Dashboard",
    items: [{ id: "overview", title: "Overview", href: "/", exact: true }],
  },
  {
    id: "aviation",
    label: "Aviation",
    items: [{ id: "tafs", title: "TAFs", href: "/aviation" }],
  },
  {
    id: "guidance",
    label: "Model guidance",
    items: [{ id: "meteogram", title: "Meteogram", href: "/meteogram" }],
  },
  {
    id: "account",
    label: "Account",
    items: [{ id: "access", title: "Access", href: "/access" }],
  },
];

/** Overview matches only "/"; every other item matches its own subtree. */
export const isNavItemActive = isStaffNavItemActive;
