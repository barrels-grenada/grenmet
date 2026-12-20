import type { AdminNavGroup } from "@barrelsgd/admin-kit/lib/navigation";
import { ChartLine, KeyRound, LayoutDashboard, Plane } from "lucide-react";

/**
 * The signed-in sidebar, in the shared admin-kit shape. Lists the pages that
 * exist; later slices add Now, Models and Satellite groups here (GMS Pro spec).
 * No page here checks a permission in the app: access to data is the
 * organisation's entitlement, decided by FastAPI, so nothing is filtered out.
 */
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
