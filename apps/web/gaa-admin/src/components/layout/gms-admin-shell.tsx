import { AdminShell } from "@barrelsgd/admin-kit/components/admin-shell";
import { Logo } from "@barrelsgd/gms/components/logo";
import { CircleUser } from "lucide-react";
import type { ReactNode } from "react";
import { RestoreDeviceAlerts } from "@/components/notifications/device-alerts";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { getCapDeskUrl } from "@/lib/env";
import { fontOptions } from "@/lib/fonts/registry";
import { CapDeskNavigation } from "@/navigation/cap-desk-navigation";
import type { MenuRights } from "@/navigation/sidebar-items";
import { offNavSearchEntries, sidebarFor } from "@/navigation/sidebar-items";

export interface GmsAdminShellUser {
  readonly avatar?: string;
  readonly email: string;
  readonly id: string;
  readonly name: string;
}

/**
 * The GMS Admin frame: the shared admin shell (`@barrelsgd/admin-kit`,
 * ADR-0068) with the GMS wordmark as the brand, the portal navigation (items
 * hidden while the focus is GMS-only appear only for who has rights in them), the
 * notification bell in the top bar, who is signed in and the two sign-out choices. The kit draws
 * the sidebar, search, layout controls and theme switch.
 */
export function GmsAdminShell({
  children,
  menuRights,
  switchedOn,
  user,
}: Readonly<{
  children: ReactNode;
  menuRights: MenuRights;
  /** The release switches of the menu that are on. */
  switchedOn: ReadonlySet<string>;
  user: GmsAdminShellUser;
}>) {
  return (
    <CapDeskNavigation deskUrl={getCapDeskUrl()}>
      <RestoreDeviceAlerts />
      <AdminShell
        brand={{
          collapsedLogo: <Logo className="size-7 shrink-0" variant="icon" />,
          hideName: true,
          href: "/",
          logo: <Logo className="h-7 w-auto" priority variant="primary" />,
          name: "GMS Admin",
        }}
        layoutControls={{ fontOptions }}
        navigation={sidebarFor(menuRights, switchedOn)}
        notifications={<NotificationBell />}
        search={{
          extraEntries: offNavSearchEntries,
          fallbackGroup: "Other",
          placeholder: "Search admin…",
        }}
        staffSignIn={{
          account: user.id,
          signOut: { action: "/auth/logout" },
        }}
        user={{
          links: [
            { href: "/profile", icon: <CircleUser />, label: "My GMS profile" },
          ],
          signOut: [
            { action: "/auth/logout", fields: { account: user.id } },
            {
              action: "/auth/logout-all",
              fields: { account: user.id },
              label: "Sign out everywhere",
            },
          ],
          user,
        }}
      >
        {children}
      </AdminShell>
    </CapDeskNavigation>
  );
}
