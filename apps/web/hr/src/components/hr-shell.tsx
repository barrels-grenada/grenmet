import { AdminShell } from "@barrelsgd/admin-kit/components/admin-shell";
import type { AdminNavGroup } from "@barrelsgd/admin-kit/lib/navigation";

export interface HrShellProps {
  children: React.ReactNode;
  navigation: AdminNavGroup[];
  /** The organisation's name; the product name stands in when it is unknown. */
  organisationName: string;
  orgSlug: string;
  user: { email: string; id: string; name: string };
}

/** The Barrels HR mark: a navy "H", the same for every organisation. */
function HrMark() {
  return (
    <span
      aria-hidden="true"
      className="bg-primary text-primary-foreground flex size-8 shrink-0 items-center justify-center rounded-lg text-base font-bold"
    >
      H
    </span>
  );
}

/**
 * The signed-in frame of every organisation page: the shared admin shell
 * (`@barrelsgd/admin-kit`, ADR-0068) with the sidebar, top bar, account menu
 * with sign-out and the phone tab bar. Light only: the app has no designed dark
 * palette, so the light/dark switch and the layout controls (which carry the
 * mode and colour preset) are left out, as in the bookings studio.
 */
export function HrShell({
  children,
  navigation,
  organisationName,
  orgSlug,
  user,
}: Readonly<HrShellProps>) {
  return (
    <AdminShell
      brand={{
        collapsedLogo: <HrMark />,
        href: `/${orgSlug}`,
        logo: <HrMark />,
        name: organisationName,
      }}
      layoutControls={false}
      navigation={navigation}
      staffSignIn={{
        account: user.id,
        coverOthers: true,
        signOut: { action: "/auth/logout" },
      }}
      themeSwitcher={false}
      user={{
        user: { email: user.email, name: user.name },
        signOut: { action: "/auth/logout" },
      }}
    >
      {children}
    </AdminShell>
  );
}
