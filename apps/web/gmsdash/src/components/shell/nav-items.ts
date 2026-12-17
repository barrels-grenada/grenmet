export interface NavItem {
  readonly href: string;
  readonly id: string;
  readonly title: string;
}

export interface NavGroup {
  readonly id: string;
  readonly items: readonly NavItem[];
  readonly label: string;
}

/**
 * The signed-in sidebar. Lists the pages that exist; later slices add
 * Now, Models and Satellite groups here (GMS Pro spec).
 */
export const NAV_GROUPS: readonly NavGroup[] = [
  {
    id: "dashboard",
    label: "Dashboard",
    items: [{ id: "overview", title: "Overview", href: "/" }],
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
export function isNavItemActive(item: NavItem, pathname: string): boolean {
  if (item.href === "/") return pathname === "/";
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}
