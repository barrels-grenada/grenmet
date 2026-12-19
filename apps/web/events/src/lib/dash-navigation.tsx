import type { AdminNavGroup } from "@barrelsgd/admin-kit/lib/navigation";
import { filterNavigation } from "@barrelsgd/admin-kit/lib/navigation";
import {
  CalendarDays,
  CalendarPlus2,
  Landmark,
  LayoutDashboard,
  ReceiptText,
  ScanLine,
  Settings2,
  ShieldCheck,
  Ticket,
  Users,
} from "lucide-react";
import type { ManagedEvent } from "@/domain/types";

/**
 * The event the console is working on: the one in the URL, or the one the
 * member last opened when a screen is not about a single event.
 */
export interface ShellEvent {
  readonly id: string;
  /** Only ticketed events have orders, attendees, door and settlement screens. */
  readonly ticketed: boolean;
  readonly title: string;
}

export function shellEventOf(
  listing: Pick<ManagedEvent, "admission" | "id" | "title">
): ShellEvent {
  return {
    id: listing.id,
    ticketed: listing.admission === "ticketed",
    title: listing.title,
  };
}

/** Why an item may be shown: read by `filterNavigation`, never by the kit. */
type Requires = "event" | "organiser" | "ticketed";

/**
 * The organiser navigation (docs/design/events.md), for the shared admin shell
 * (ADR-0068). Overview is always there. Everything else needs an organiser
 * workspace; the event group needs a selected event, and its orders, attendees,
 * door and finance items a ticketed one, so the sidebar, the search and the
 * phone tab bar never offer a screen that does not exist for the event. FastAPI
 * still decides access on every read.
 */
export function dashNavigation(
  event: ShellEvent | null,
  hasOrganiser = true
): AdminNavGroup[] {
  const editor = event ? `/dash/events/${encodeURIComponent(event.id)}` : "";
  const groups: AdminNavGroup[] = [
    {
      id: "organiser",
      items: [
        {
          id: "overview",
          title: "Overview",
          url: "/dash",
          activeMatch: "exact",
          icon: <LayoutDashboard />,
          tab: true,
        },
        {
          id: "events",
          title: "My events",
          url: "/dash/events",
          icon: <CalendarDays />,
          requires: "organiser" satisfies Requires,
          tab: true,
        },
        {
          id: "build",
          title: "Build event",
          url: "/dash/events/new",
          icon: <CalendarPlus2 />,
          requires: "organiser" satisfies Requires,
          tab: true,
        },
      ],
    },
    {
      id: "event",
      label: event?.title ?? "Event",
      items: [
        {
          id: "tickets",
          title: "Tickets & capacity",
          url: `${editor}#admission`,
          activeMatch: "exact",
          icon: <Ticket />,
          requires: "event" satisfies Requires,
        },
        {
          id: "orders",
          title: "Orders",
          url: `${editor}/orders`,
          icon: <ReceiptText />,
          requires: "ticketed" satisfies Requires,
        },
        {
          id: "attendees",
          title: "Attendees",
          url: `${editor}/attendees`,
          icon: <Users />,
          requires: "ticketed" satisfies Requires,
        },
        {
          id: "door",
          title: "Door & box office",
          url: `${editor}/door`,
          activePrefixes: [`${editor}/outlet`],
          icon: <ScanLine />,
          requires: "ticketed" satisfies Requires,
          tab: true,
        },
        {
          id: "finance",
          title: "Finance",
          url: `${editor}/settlement`,
          icon: <Landmark />,
          requires: "ticketed" satisfies Requires,
        },
      ],
    },
    {
      id: "organisation",
      items: [
        {
          id: "team",
          title: "Team and roles",
          url: "/dash/team",
          icon: <ShieldCheck />,
          requires: "organiser" satisfies Requires,
        },
        {
          id: "settings",
          title: "Settings",
          url: "/dash/settings",
          icon: <Settings2 />,
          requires: "organiser" satisfies Requires,
        },
      ],
    },
  ];
  return filterNavigation(groups, (item) => {
    switch (item.requires as Requires | undefined) {
      case "organiser":
        return hasOrganiser;
      case "event":
        return hasOrganiser && event !== null;
      case "ticketed":
        return hasOrganiser && event?.ticketed === true;
      default:
        return true;
    }
  });
}
