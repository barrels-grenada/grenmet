export interface StaffNavItem {
  /** Match only this exact path (home pages); default matches the subtree. */
  readonly exact?: boolean;
  readonly href: string;
  readonly id: string;
  readonly title: string;
}

export interface StaffNavGroup {
  readonly id: string;
  readonly items: readonly StaffNavItem[];
  readonly label: string;
}

/** An `exact` item matches only its own path; every other matches its subtree. */
export function isStaffNavItemActive(
  item: StaffNavItem,
  pathname: string
): boolean {
  if (item.exact) return pathname === item.href;
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}
