import type {
  AdminNavGroup,
  AdminNavLinkItem,
} from "@barrelsgd/admin-kit/lib/navigation";
import {
  Bus,
  CalendarClock,
  CircleAlert,
  CirclePlus,
  Inbox,
  LayoutList,
  LifeBuoy,
  MapPin,
  MonitorCog,
  Package,
  PackageCheck,
  PackageSearch,
  Settings2,
  ShoppingCart,
  SprayCan,
  SquareStack,
  Users,
} from "lucide-react";
import type { ServiceRights } from "@/lib/service-rights";

export type ServiceId = "bus" | "janitor" | "stores" | "tickets";

interface Service {
  readonly about: string;
  readonly id: ServiceId;
  readonly items: readonly (AdminNavLinkItem & {
    /** Shown only with this right; without one, with the service. */
    readonly right?: keyof ServiceRights;
  })[];
  readonly link: AdminNavLinkItem;
  readonly title: string;
}

/** The airport services, each with its own pages (docs/design/ops.md, "Airport services"). */
export const SERVICES: readonly Service[] = [
  {
    id: "tickets",
    title: "Tickets",
    about: "Report what is broken, and see when it is done",
    link: {
      id: "tickets",
      title: "Tickets",
      url: "/tickets",
      icon: <LifeBuoy />,
    },
    items: [
      {
        id: "tickets-mine",
        title: "My tickets",
        url: "/tickets",
        activeMatch: "exact",
        icon: <LayoutList />,
        tab: true,
      },
      {
        id: "tickets-new",
        title: "Report",
        url: "/tickets/new",
        icon: <CirclePlus />,
        tab: true,
      },
      {
        id: "tickets-computers",
        title: "IT Services",
        url: "/tickets/team/computers",
        icon: <MonitorCog />,
        right: "ticketsComputers",
        tab: true,
      },
      {
        id: "tickets-other",
        title: "Duty manager",
        url: "/tickets/team/other",
        icon: <Inbox />,
        right: "ticketsOther",
        tab: true,
      },
    ],
  },
  {
    id: "bus",
    title: "Bus",
    about: "Today's staff bus runs, the timetable and the stops",
    link: { id: "bus", title: "Bus", url: "/bus", icon: <Bus /> },
    items: [
      {
        id: "bus-overview",
        title: "Today",
        url: "/bus",
        activeMatch: "exact",
        activePrefixes: ["/bus/runs"],
        icon: <LayoutList />,
        tab: true,
      },
      {
        id: "bus-timetable",
        title: "Timetable",
        url: "/bus/timetable",
        icon: <CalendarClock />,
        tab: true,
      },
      {
        id: "bus-stops",
        title: "Stops",
        url: "/bus/stops",
        icon: <MapPin />,
        tab: true,
      },
    ],
  },
  {
    id: "janitor",
    title: "Janitor",
    about: "Cleaning today, reported problems, shifts and staff",
    link: {
      id: "janitor",
      title: "Janitor",
      url: "/janitor",
      icon: <SprayCan />,
    },
    items: [
      {
        id: "janitor-overview",
        title: "Today",
        url: "/janitor",
        activeMatch: "exact",
        activePrefixes: ["/janitor/today"],
        icon: <LayoutList />,
        tab: true,
      },
      {
        id: "janitor-problems",
        title: "Problems",
        url: "/janitor/problems",
        icon: <CircleAlert />,
        right: "janitorProblems",
        tab: true,
      },
      {
        id: "janitor-areas",
        title: "Areas",
        url: "/janitor/areas",
        icon: <SquareStack />,
        tab: true,
      },
      {
        id: "janitor-shifts",
        title: "Shifts",
        url: "/janitor/shifts",
        icon: <CalendarClock />,
        tab: true,
      },
      {
        id: "janitor-staff",
        title: "Staff",
        url: "/janitor/staff",
        icon: <Users />,
      },
      {
        id: "janitor-setup",
        title: "Setup",
        url: "/janitor/setup",
        icon: <Settings2 />,
      },
    ],
  },
  {
    id: "stores",
    title: "Stores",
    about: "Ask for supplies, stock and deliveries",
    link: { id: "stores", title: "Stores", url: "/stores", icon: <Package /> },
    items: [
      {
        id: "stores-requisition",
        title: "Requisition",
        url: "/stores/sales",
        icon: <ShoppingCart />,
        tab: true,
      },
      {
        id: "stores-inventory",
        title: "Inventory",
        url: "/stores/inventory",
        icon: <PackageSearch />,
        tab: true,
      },
      {
        id: "stores-delivered",
        title: "Delivered",
        url: "/stores/settlements",
        icon: <PackageCheck />,
        tab: true,
      },
    ],
  },
];

/**
 * The menu groups of the services this person has. Inside a service its own pages come
 * first and take the phone's tab bar; the others are one press away.
 */
export function servicesNavigation(
  rights: ServiceRights,
  current?: ServiceId
): AdminNavGroup[] {
  const own = SERVICES.find(({ id }) => id === current);
  const others = SERVICES.filter(({ id }) => rights[id] && id !== current);
  return [
    ...(own
      ? [
          {
            id: own.id,
            label: own.title,
            items: own.items.filter(({ right }) => !right || rights[right]),
          },
        ]
      : []),
    ...(others.length > 0
      ? [
          {
            id: "services",
            label: own ? "Other airport services" : "Airport services",
            items: others.map(({ link }) => link),
          },
        ]
      : []),
  ];
}
