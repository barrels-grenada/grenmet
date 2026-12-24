import type { AdminNavGroup } from "@barrelsgd/admin-kit/lib/navigation";
import { ChartLine, KeyRound, LayoutDashboard, Plane } from "lucide-react";

/** FastAPI still checks membership and entitlement on each protected read. */
export const NAV_GROUPS: readonly AdminNavGroup[] = [
  {
    id: "dashboard",
    label: "Dashboard",
    items: [
      {
        id: "overview",
        title: "Overview",
        url: "/",
        activeMatch: "exact",
        icon: <LayoutDashboard />,
        tab: true,
      },
    ],
  },
  {
    id: "aviation",
    label: "Aviation",
    items: [
      {
        id: "tafs",
        title: "TAFs",
        url: "/aviation",
        icon: <Plane />,
        tab: true,
      },
    ],
  },
  {
    id: "guidance",
    label: "Model guidance",
    items: [
      {
        id: "meteogram",
        title: "Meteogram",
        url: "/meteogram",
        icon: <ChartLine />,
        tab: true,
      },
    ],
  },
  {
    id: "account",
    label: "Account",
    items: [
      {
        id: "access",
        title: "Access",
        url: "/access",
        icon: <KeyRound />,
        tab: true,
      },
    ],
  },
];

export const BASIC_NAV_GROUPS = NAV_GROUPS.filter(
  (group) => group.id === "dashboard" || group.id === "account"
);
