import { AdminShell } from "@barrelsgd/admin-kit/components/admin-shell";
import { visibleNav } from "@/components/console-nav";
import type { ConsoleHolder } from "@/lib/console-access";

/**
 * The console frame: the shared admin shell (`@barrelsgd/admin-kit`, ADR-0068)
 * with the Barrels foundation palette from `globals.css`. Navigation is
 * filtered by the person's keys. Light only, so the theme switcher and layout
 * controls are off (src/lib/display-defaults.ts).
 */
export function ConsoleShell({
  account,
  children,
  email,
  holder,
  name,
}: Readonly<{
  /** The signed-in account's id. */
  account: string;
  children: React.ReactNode;
  email: string;
  holder: ConsoleHolder;
  name: string;
}>) {
  return (
    <AdminShell
      brand={{
        href: "/",
        logo: (
          <span
            aria-hidden="true"
            className="bg-primary text-primary-foreground flex size-8 shrink-0 items-center justify-center rounded-lg text-sm font-semibold"
          >
            B
          </span>
        ),
        name: "Barrels admin",
      }}
      breadcrumb={
        <span className="text-muted-foreground text-sm">
          Barrels control plane
        </span>
      }
      layoutControls={false}
      navigation={visibleNav(holder)}
      staffSignIn={{
        account,
        coverOthers: true,
        signOut: { action: "/auth/logout" },
      }}
      themeSwitcher={false}
      user={{
        user: { email, name },
        signOut: { action: "/auth/logout" },
      }}
    >
      <div className="space-y-6">{children}</div>
    </AdminShell>
  );
}
