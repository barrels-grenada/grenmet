import {
  AlertTriangle,
  BookOpen,
  Bus,
  Calculator,
  Calendar,
  CalendarDays,
  ClipboardCheck,
  CloudSun,
  Contact,
  FileText,
  Fingerprint,
  Gauge,
  House,
  Library,
  type LucideIcon,
  NotebookPen,
  Package,
  Plane,
  Radar,
  ShieldCheck,
  SlidersHorizontal,
  SprayCan,
  Thermometer,
  Ticket,
  Tornado,
  Users,
  Waves,
} from "lucide-react";
import { capDeskHref } from "@/lib/cap-desk-paths";

export type NavBadge = "new" | "soon";

export interface NavSubItem {
  badge?: NavBadge;
  disabled?: boolean;
  icon?: LucideIcon;
  id: string;
  newTab?: boolean;
  title: string;
  url: string;
}

interface NavItemBase {
  badge?: NavBadge;
  disabled?: boolean;
  icon?: LucideIcon;
  id: string;
  newTab?: boolean;
  title: string;
}

export interface NavMainLinkItem extends NavItemBase {
  subItems?: never;
  url: string;
}

export interface NavMainParentItem extends NavItemBase {
  subItems: NavSubItem[];
}

export type NavMainItem = NavMainLinkItem | NavMainParentItem;

export interface NavGroup {
  id: number;
  items: NavMainItem[];
  label?: string;
}

// Placeholder destination for target-IA sections that have no page yet.
// Keeps the "still beta" nav honest: every item lands somewhere real (no 404s)
// while keeping unfinished sections reachable.

// Group order is deliberate: daily coordination and HR (the actively built
// surface) sit ungrouped up top, then "Products" (every forecaster-facing
// product and composer), then "Services" (Climate & Data), then station
// "Operations".
const allSidebarItems: NavGroup[] = [
  {
    id: 1,
    items: [
      { id: "home", title: "Home", url: "/", icon: House },
      { id: "calendar", title: "Calendar", url: "/calendar", icon: Calendar },
      {
        // Ordered by daily rhythm: the dashboard people land on, the forms they
        // file, then the supervisory surfaces. HR Setup is deliberately absent
        // — it is configuration, reached from the dashboard's HR Setup card,
        // not a daily destination.
        id: "hr",
        title: "Human Resources",
        icon: Contact,
        subItems: [
          { id: "hr-dashboard", title: "Home", url: "/hr", icon: Gauge },
          {
            id: "hr-documents",
            title: "Records",
            url: "/hr/documents",
            icon: FileText,
          },
          {
            id: "hr-forms",
            title: "Requests",
            url: "/hr/forms",
            icon: FileText,
          },
          {
            id: "hr-approvals",
            title: "Team approvals",
            url: "/hr/approvals",
            icon: ClipboardCheck,
          },
          {
            id: "hr-terminal",
            title: "Terminal punches",
            url: "/hr/terminal",
            icon: Fingerprint,
          },
          {
            id: "hr-payroll",
            title: "Payroll inputs",
            url: "/hr/payroll",
            icon: Calculator,
          },
          {
            id: "roster",
            title: "Duty Roster",
            url: "/roster",
            icon: CalendarDays,
          },
        ],
      },
      { id: "staff", title: "Staff", url: "/users", icon: Users },
      { id: "roles", title: "Roles", url: "/roles", icon: ShieldCheck },
    ],
  },
  {
    id: 2,
    label: "Products",
    // Ordered by the production rhythm, most frequent first: hourly
    // observations, continuous station monitoring, the 3×-daily forecast desk,
    // scheduled aviation products, daily bulletins/outlooks, and event-driven
    // alerting last.
    items: [
      {
        id: "eregister",
        title: "wxRegister",
        url: "/wxproducts/hourly",
        icon: NotebookPen,
      },
      { id: "wxwatch", title: "WxWatch", url: "/wxwatch", icon: Radar },
      {
        id: "forecasts",
        title: "Forecasts",
        url: "/wxproducts/fcsts",
        icon: CloudSun,
      },
      {
        id: "climate-bulletin",
        title: "Climate Bulletin",
        url: "/wxproducts/climate",
        icon: CalendarDays,
      },
      {
        id: "taf-metar",
        title: "TAF/Metar Composer",
        url: "/wxproducts/aviation",
        icon: Plane,
      },
      {
        id: "aviation-warnings",
        title: "Aviation warnings",
        url: "/wxproducts/warnings",
        icon: AlertTriangle,
      },
      {
        id: "bulletin-marine",
        title: "Alerts",
        url: "/wxproducts/alerts",
        icon: Waves,
      },
      {
        id: "products-tc-outlook",
        title: "NHC Products",
        url: "/wxproducts/nhc",
        icon: Tornado,
      },
      {
        id: "cap-composer",
        title: "CAP Composer",
        url: "/cap",
        icon: AlertTriangle,
      },
      {
        id: "cap-administration",
        title: "CAP Administration",
        icon: ShieldCheck,
        subItems: [
          { id: "cap-settings", title: "Settings", url: "/cap/settings" },
          { id: "cap-feeds", title: "External feeds", url: "/cap/feeds" },
          { id: "cap-areas", title: "Predefined areas", url: "/cap/areas" },
          { id: "cap-audit", title: "Audit history", url: "/cap/audit" },
          { id: "cap-import", title: "Import alert", url: "/cap/import" },
          {
            id: "cap-integrations",
            title: "Integrations",
            url: "/cap/integrations",
          },
        ],
      },
    ],
  },
  {
    id: 3,
    label: "Services",
    items: [
      {
        id: "climate-data",
        title: "Climate & Data",
        url: "/climate",
        icon: Thermometer,
      },
      {
        id: "quality-metrics",
        title: "Quality metrics",
        url: "/quality-metrics",
        icon: Gauge,
      },
      {
        id: "quality-limits",
        title: "Value-check limits",
        url: "/quality-limits",
        icon: SlidersHorizontal,
      },
    ],
  },
  {
    id: 4,
    label: "Operations",
    // Ordered like Products — daily scheduled operations first (transport and
    // facility runs happen every shift/day), then as-needed supplies, then
    // event-driven tickets, with reference material last.
    items: [
      {
        // Admin portal; drivers and staff use their own apps.
        id: "bus",
        title: "Bus",
        icon: Bus,
        subItems: [
          { id: "bus-overview", title: "Overview", url: "/bus" },
          { id: "bus-timetable", title: "Timetable", url: "/bus/timetable" },
          { id: "bus-stops", title: "Stops", url: "/bus/stops" },
        ],
      },
      {
        // Admin/monitoring portal; field work happens in the janitor PWA.
        id: "janitor",
        title: "Janitor",
        icon: SprayCan,
        subItems: [
          { id: "janitor-overview", title: "Overview", url: "/janitor" },
          { id: "janitor-areas", title: "Areas", url: "/janitor/areas" },
          { id: "janitor-shifts", title: "Shifts", url: "/janitor/shifts" },
          { id: "janitor-staff", title: "Staff", url: "/janitor/staff" },
          { id: "janitor-setup", title: "Setup", url: "/janitor/setup" },
        ],
      },
      {
        // Repurposed salesbus module: internal stores/supplies requisition.
        // Routes keep the /salesbus prefix until the pages are reworked.
        id: "stores",
        title: "Stores",
        icon: Package,
        subItems: [
          {
            id: "stores-requisition",
            title: "Requisition",
            url: "/salesbus/sales",
          },
          {
            id: "stores-inventory",
            title: "Inventory",
            url: "/salesbus/inventory",
          },
          {
            id: "stores-delivered",
            title: "Delivered",
            url: "/salesbus/settlements",
          },
        ],
      },
      {
        id: "it-tickets",
        title: "IT Tickets",
        url: "/it-tickets",
        icon: Ticket,
      },
      {
        id: "resources",
        title: "Resources",
        url: "/resources",
        icon: BookOpen,
      },
      {
        id: "docs",
        title: "Documentation",
        url: "/docs",
        icon: Library,
      },
    ],
  },
];

/**
 * Items hidden from the sidebar (and the search dialog, which reads it) while
 * the owner's focus is GMS-only (15 Dec 2026). The entries above stay as they
 * are; delete an id from this list to bring its item back.
 */
export const HIDDEN_SIDEBAR_ITEM_IDS: ReadonlySet<string> = new Set([
  "calendar",
  "hr",
  "bus",
  "janitor",
  "stores",
  "it-tickets",
  "resources",
  "docs",
]);

/** Drops hidden items, and any group left with no items. */
export function visibleSidebarGroups(
  groups: readonly NavGroup[],
  hidden: ReadonlySet<string> = HIDDEN_SIDEBAR_ITEM_IDS
): NavGroup[] {
  return groups.flatMap((group) => {
    const items = group.items.filter((item) => !hidden.has(item.id));
    return items.length > 0 ? [{ ...group, items }] : [];
  });
}

export const sidebarItems: NavGroup[] = visibleSidebarGroups(allSidebarItems);

export { allSidebarItems };

export function sidebarItemsForCapDesk(
  deskUrl: string | undefined
): NavGroup[] {
  if (!deskUrl) return sidebarItems;

  return sidebarItems.map((group) => ({
    ...group,
    items: group.items.map((item) => {
      if (item.id === "cap-administration" && item.subItems) {
        return {
          ...item,
          subItems: item.subItems.map((subItem) => ({
            ...subItem,
            url: capDeskHref(subItem.url, deskUrl),
          })),
        };
      }
      if (item.id === "cap-composer" && "url" in item) {
        return { ...item, url: capDeskHref(item.url, deskUrl) };
      }
      return item;
    }),
  }));
}
