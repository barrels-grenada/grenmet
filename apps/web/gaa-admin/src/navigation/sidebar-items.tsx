import type {
  AdminNavGroup,
  AdminSearchEntry,
} from "@barrelsgd/admin-kit/lib/navigation";
import {
  filterNavigation,
  releaseSwitchesIn,
  withoutSwitchedOff,
} from "@barrelsgd/admin-kit/lib/navigation";
import {
  AlertTriangle,
  ArrowLeftRight,
  BookOpen,
  Bus,
  Calculator,
  Calendar,
  CalendarDays,
  ClipboardCheck,
  CloudSun,
  Contact,
  FileBarChart,
  FileText,
  Fingerprint,
  Gauge,
  House,
  LayoutGrid,
  Library,
  NotebookPen,
  Package,
  Plane,
  Radar,
  SlidersHorizontal,
  SprayCan,
  Target,
  Thermometer,
  Ticket,
  Tornado,
  Users,
  Waves,
} from "lucide-react";

export type NavGroup = AdminNavGroup;

// Placeholder destination for target-IA sections that have no page yet.
// Keeps the "still beta" nav honest: every item lands somewhere real (no 404s)
// while keeping unfinished sections reachable.

// Group order is deliberate: daily coordination and HR (the actively built
// surface) sit ungrouped up top, then "Products" (every forecaster-facing
// product and composer), then "Services" (quality pages, documentation), then station
// "Operations".
const allSidebarItems: AdminNavGroup[] = [
  {
    id: "group-1",
    items: [
      { id: "home", title: "Home", url: "/", icon: <House /> },
      {
        // Written and taken over at every change of shift in the Met Office.
        id: "shift-handover",
        releaseSwitch: "met-shift-page",
        title: "Shift handover",
        url: "/handover",
        icon: <ArrowLeftRight />,
      },
      {
        // Daily staff things only; the full HR parent item below stays hidden.
        id: "human-resources",
        title: "Human Resources",
        url: "/hr",
        icon: <Contact />,
      },
      {
        id: "calendar",
        title: "Calendar",
        url: "/calendar",
        icon: <Calendar />,
      },
      {
        // Ordered by daily rhythm: the dashboard people land on, the forms they
        // file, then the supervisory surfaces. HR Setup is deliberately absent
        // — it is configuration, reached from the dashboard's HR Setup card,
        // not a daily destination.
        id: "hr",
        title: "Human Resources",
        icon: <Contact />,
        subItems: [
          { id: "hr-dashboard", title: "Home", url: "/hr", icon: <Gauge /> },
          {
            id: "hr-documents",
            title: "Records",
            url: "/hr/documents",
            icon: <FileText />,
          },
          {
            id: "hr-forms",
            title: "Requests",
            url: "/hr/forms",
            icon: <FileText />,
          },
          {
            id: "hr-approvals",
            title: "Team approvals",
            url: "/hr/approvals",
            icon: <ClipboardCheck />,
          },
          {
            id: "hr-terminal",
            title: "Terminal punches",
            url: "/hr/terminal",
            icon: <Fingerprint />,
          },
          {
            id: "hr-payroll",
            title: "Payroll inputs",
            url: "/hr/payroll",
            icon: <Calculator />,
          },
          {
            id: "roster",
            title: "Duty Roster",
            url: "/roster",
            icon: <CalendarDays />,
          },
        ],
      },
    ],
  },
  {
    id: "group-2",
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
        icon: <NotebookPen />,
      },
      { id: "wxwatch", title: "WxWatch", url: "/wxwatch", icon: <Radar /> },
      {
        id: "forecasts",
        title: "Forecasts",
        url: "/wxproducts/fcsts",
        icon: <CloudSun />,
      },
      {
        // One entry for both: the plain-text composer is linked from this page,
        // and stays usable while the structured desk is off.
        id: "taf",
        title: "TAF",
        url: "/wxproducts/taf",
        icon: <Plane />,
        activePrefixes: ["/wxproducts/aviation"],
      },
      {
        id: "aviation-warnings",
        title: "Aviation warnings",
        url: "/wxproducts/warnings",
        icon: <AlertTriangle />,
      },
      {
        id: "bulletin-marine",
        title: "Alerts",
        url: "/wxproducts/alerts",
        icon: <Waves />,
      },
      {
        id: "products-tc-outlook",
        title: "NHC Products",
        url: "/wxproducts/nhc",
        icon: <Tornado />,
      },
      {
        id: "climate-data",
        title: "Climate & Data",
        url: "/climate",
        icon: <Thermometer />,
      },
    ],
  },
  {
    id: "group-3",
    label: "Services",
    items: [
      {
        id: "quality-metrics",
        title: "Quality metrics",
        url: "/quality-metrics",
        icon: <Gauge />,
      },
      {
        id: "forecast-verification",
        title: "Forecast verification",
        url: "/forecast-verification",
        icon: <Target />,
      },
      {
        id: "quality-limits",
        title: "Value-check limits",
        url: "/quality-limits",
        icon: <SlidersHorizontal />,
      },
      {
        // Its own layout and way back, so it opens beside the work (owner, 23 Dec).
        id: "docs",
        title: "Documentation",
        url: "/docs",
        icon: <Library />,
        newTab: true,
      },
    ],
  },
  {
    id: "group-4",
    label: "Operations",
    // Ordered like Products — daily scheduled operations first (transport and
    // facility runs happen every shift/day), then as-needed supplies, then
    // event-driven tickets, with reference material last.
    items: [
      {
        // Admin portal; drivers and staff use their own apps.
        id: "bus",
        title: "Bus",
        icon: <Bus />,
        subItems: [
          { id: "bus-overview", title: "Today", url: "/bus" },
          { id: "bus-timetable", title: "Timetable", url: "/bus/timetable" },
          { id: "bus-stops", title: "Stops", url: "/bus/stops" },
        ],
      },
      {
        // Admin/monitoring portal; field work happens in the janitor PWA.
        id: "janitor",
        title: "Janitor",
        icon: <SprayCan />,
        subItems: [
          { id: "janitor-overview", title: "Today", url: "/janitor" },
          {
            id: "janitor-problems",
            title: "Problems",
            url: "/janitor/problems",
          },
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
        icon: <Package />,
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
        icon: <Ticket />,
      },
      {
        id: "resources",
        title: "Resources",
        url: "/resources",
        icon: <BookOpen />,
      },
    ],
  },
];

/**
 * Items hidden from the sidebar (and the search dialog, which reads it) while
 * the owner's focus is GMS-only (15 Dec 2026). The entries above stay as they
 * are; delete an id from this list to bring its item back for everybody.
 * `sidebarFor` brings Janitor back for the people who work with it (#2893).
 */
export const HIDDEN_SIDEBAR_ITEM_IDS: ReadonlySet<string> = new Set([
  "hr",
  "bus",
  "janitor",
  "stores",
  "it-tickets",
  "resources",
]);

/** Drops hidden items, and any group left with no items. */
export function visibleSidebarGroups(
  groups: readonly AdminNavGroup[],
  hidden: ReadonlySet<string> = HIDDEN_SIDEBAR_ITEM_IDS
): AdminNavGroup[] {
  return filterNavigation(groups, (item) => !hidden.has(item.id));
}

export const sidebarItems: NavGroup[] = visibleSidebarGroups(allSidebarItems);

/** The menu entries that depend on the signed-in person's rights. */
export interface MenuRights {
  readonly janitor: boolean;
  readonly janitorProblems: boolean;
  readonly qualityLimits: boolean;
  readonly qualityMetrics: boolean;
}

export const NO_MENU_RIGHTS: MenuRights = {
  janitor: false,
  janitorProblems: false,
  qualityLimits: false,
  qualityMetrics: false,
};

/** What the layout asks the API: the switches of unfinished features in the menu. */
export const MENU_SWITCHES: readonly string[] =
  releaseSwitchesIn(allSidebarItems);

/**
 * One person's sidebar: Janitor comes back for who has the janitor rights, the two
 * quality pages show only with their rights, and an item with a `releaseSwitch`
 * shows only while that is in `switchedOn`.
 */
export function sidebarFor(
  rights: MenuRights,
  switchedOn: ReadonlySet<string>
): NavGroup[] {
  return withoutSwitchedOff(groupsFor(rights), switchedOn);
}

function groupsFor(rights: MenuRights): NavGroup[] {
  const hidden = new Set(HIDDEN_SIDEBAR_ITEM_IDS);
  if (rights.janitor) {
    hidden.delete("janitor");
    if (!rights.janitorProblems) hidden.add("janitor-problems");
  }
  if (!rights.qualityMetrics) hidden.add("quality-metrics");
  if (!rights.qualityLimits) hidden.add("quality-limits");
  return visibleSidebarGroups(allSidebarItems, hidden);
}

export { allSidebarItems };

/**
 * Reachable pages that are deliberately not in the sidebar, each launched from
 * a page that is. They stay findable in the search palette, so leaving the nav
 * does not mean leaving the product.
 */
export const offNavSearchEntries: readonly AdminSearchEntry[] = [
  {
    group: "Administration",
    icon: <SlidersHorizontal />,
    id: "organisation-settings",
    label: "Organisation settings",
    url: "/roles",
  },
  {
    group: "Administration",
    icon: <Users />,
    id: "staff",
    label: "Staff accounts",
    url: "/users",
  },
  {
    group: "Products",
    icon: <CalendarDays />,
    id: "climate-bulletin",
    label: "Climate Bulletin",
    url: "/wxproducts/climate",
  },
  {
    group: "Products",
    icon: <Plane />,
    id: "taf-metar",
    label: "TAF / METAR Composer",
    url: "/wxproducts/aviation",
  },
  {
    group: "Human Resources",
    icon: <LayoutGrid />,
    id: "hr-setup",
    label: "HR Setup",
    url: "/hr-setup",
  },
  {
    group: "Human Resources",
    icon: <FileBarChart />,
    id: "hr-reports",
    label: "Reports",
    url: "/hr/reports",
  },
];
