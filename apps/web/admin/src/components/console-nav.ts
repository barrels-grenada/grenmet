import type { LucideIcon } from "lucide-react";
import {
  BadgeCheck,
  Building2,
  ClipboardCheck,
  Clock,
  CreditCard,
  FileText,
  Flag,
  KeyRound,
  LayoutDashboard,
  Mail,
  ScrollText,
  ShieldCheck,
  Store,
  UserRound,
  Users,
} from "lucide-react";
import type { ConsoleHolder, SectionAccess } from "@/lib/console-access";
import { accessForPath, canOpen } from "@/lib/console-access";

export interface ConsoleNavItem {
  readonly access: SectionAccess;
  readonly href: string;
  readonly icon: LucideIcon;
  readonly title: string;
}

export interface ConsoleNavGroup {
  readonly items: readonly ConsoleNavItem[];
  readonly label: string;
}

/** Console navigation, grouped like the GMS portal sidebar. */
export const CONSOLE_NAV: readonly ConsoleNavGroup[] = [
  {
    label: "Platform",
    items: [
      {
        access: accessForPath("/"),
        href: "/",
        icon: LayoutDashboard,
        title: "Overview",
      },
      {
        access: accessForPath("/organisations"),
        href: "/organisations",
        icon: Building2,
        title: "Organisations",
      },
      {
        access: accessForPath("/moderation"),
        href: "/moderation",
        icon: BadgeCheck,
        title: "Moderation",
      },
      {
        access: accessForPath("/bookings/listings"),
        href: "/bookings/listings",
        icon: Store,
        title: "Bookings listings",
      },
      {
        access: accessForPath("/audit"),
        href: "/audit",
        icon: ScrollText,
        title: "Audit",
      },
      {
        access: accessForPath("/people"),
        href: "/people",
        icon: UserRound,
        title: "People",
      },
      {
        access: accessForPath("/mailing-lists"),
        href: "/mailing-lists",
        icon: Mail,
        title: "Mailing lists",
      },
      {
        access: accessForPath("/roles"),
        href: "/roles",
        icon: KeyRound,
        title: "Roles",
      },
      {
        access: accessForPath("/access-reviews"),
        href: "/access-reviews",
        icon: ClipboardCheck,
        title: "Access reviews",
      },
    ],
  },
  {
    label: "Billing",
    items: [
      {
        access: accessForPath("/invoices"),
        href: "/invoices",
        icon: FileText,
        title: "Invoices",
      },
      {
        access: accessForPath("/receivables"),
        href: "/receivables",
        icon: Clock,
        title: "Receivables",
      },
      {
        access: accessForPath("/customers"),
        href: "/customers",
        icon: Users,
        title: "Customers",
      },
      {
        access: accessForPath("/payments"),
        href: "/payments",
        icon: CreditCard,
        title: "Payments",
      },
    ],
  },
  {
    label: "Settings",
    items: [
      {
        access: accessForPath("/flags"),
        href: "/flags",
        icon: Flag,
        title: "Feature flags",
      },
      {
        access: accessForPath("/superusers"),
        href: "/superusers",
        icon: ShieldCheck,
        title: "Superusers",
      },
    ],
  },
];

/** Overview matches only itself; every other item also owns its sub-pages. */
export function isNavItemActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** The navigation a person may see: only sections whose key they hold, no empty groups. */
export function visibleNav(holder: ConsoleHolder): readonly ConsoleNavGroup[] {
  return CONSOLE_NAV.map((group) => ({
    ...group,
    items: group.items.filter((item) => canOpen(holder, item.access)),
  })).filter((group) => group.items.length > 0);
}
