import type { AdminNavGroup } from "@barrelsgd/admin-kit/lib/navigation";
import { filterNavigation } from "@barrelsgd/admin-kit/lib/navigation";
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
  MonitorSmartphone,
  ScrollText,
  ShieldCheck,
  Store,
  UserRound,
  Users,
} from "lucide-react";
import type { ConsoleHolder } from "@/lib/console-access";
import { accessForPath, canOpen } from "@/lib/console-access";

/**
 * Console navigation for the shared admin shell (ADR-0068). `requires` carries
 * the section's access (`accessForPath`), which `visibleNav` checks per person.
 * Display only: FastAPI re-checks every call.
 */
function item(
  id: string,
  title: string,
  url: string,
  icon: React.ReactNode,
  extra: { activeMatch?: "exact"; tab?: boolean } = {}
) {
  return { id, title, url, icon, requires: accessForPath(url), ...extra };
}

export const CONSOLE_NAV: readonly AdminNavGroup[] = [
  {
    id: "platform",
    label: "Platform",
    items: [
      item("overview", "Overview", "/", <LayoutDashboard />, {
        activeMatch: "exact",
        tab: true,
      }),
      item("organisations", "Organisations", "/organisations", <Building2 />, {
        tab: true,
      }),
      item("moderation", "Moderation", "/moderation", <BadgeCheck />, {
        tab: true,
      }),
      item("listings", "Bookings listings", "/bookings/listings", <Store />),
      item("devices", "Devices", "/devices", <MonitorSmartphone />),
      item("audit", "Audit", "/audit", <ScrollText />, { tab: true }),
      item("people", "People", "/people", <UserRound />),
      item("mailing-lists", "Mailing lists", "/mailing-lists", <Mail />),
      item("roles", "Roles", "/roles", <KeyRound />),
      item(
        "access-reviews",
        "Access reviews",
        "/access-reviews",
        <ClipboardCheck />
      ),
    ],
  },
  {
    id: "billing",
    label: "Billing",
    items: [
      item("invoices", "Invoices", "/invoices", <FileText />),
      item("receivables", "Receivables", "/receivables", <Clock />),
      item("customers", "Customers", "/customers", <Users />),
      item("payments", "Payments", "/payments", <CreditCard />),
    ],
  },
  {
    id: "settings",
    label: "Settings",
    items: [
      item("flags", "Feature flags", "/flags", <Flag />),
      item("superusers", "Superusers", "/superusers", <ShieldCheck />),
    ],
  },
];

/** The navigation a person may see: only sections whose key they hold, no empty groups. */
export function visibleNav(holder: ConsoleHolder): AdminNavGroup[] {
  return filterNavigation(CONSOLE_NAV, (entry) =>
    canOpen(holder, (entry.requires ?? "any") as string)
  );
}
