import { AdminShell } from "@barrelsgd/admin-kit/components/admin-shell";
import { Logo } from "@barrelsgd/gms/components/logo";
import type { ReactNode } from "react";
import { BASIC_NAV_GROUPS, NAV_GROUPS } from "./nav-items";

const CREDIT =
  "A Grenada Meteorological Service client service, built by Barrels Grenada.";
export const DISCLAIMER = `${CREDIT} Model guidance is not an official forecast.`;

/**
 * The signed-in shell: the shared admin shell (`@barrelsgd/admin-kit`,
 * ADR-0068) with GMS Pro's navigation. The kit has no footer slot, so the
 * disclaimer sits at the end of the page content. Signed-out visitors never
 * reach it.
 */
export function AppShell({
  accountId,
  children,
  email,
  entitled,
  name,
}: {
  /** Whose page this is: sign-out from an old page ends nobody else's. */
  readonly accountId: string;
  readonly children: ReactNode;
  readonly email: string;
  readonly entitled: boolean;
  readonly name?: string;
}) {
  return (
    <AdminShell
      brand={{
        href: "/",
        logo: (
          <Logo
            alt="Grenada Meteorological Service"
            className="h-7 w-auto"
            variant="monogram"
          />
        ),
        name: "GMS Pro",
      }}
      breadcrumb={
        <span className="text-muted-foreground text-sm">
          {entitled
            ? "Model guidance for Grenada forecasters"
            : "Grenada Meteorological Service"}
        </span>
      }
      layoutControls={false}
      navigation={entitled ? NAV_GROUPS : BASIC_NAV_GROUPS}
      themeSwitcher={false}
      user={{
        user: { email, name: name ?? email },
        signOut: { action: "/auth/logout", fields: { account: accountId } },
      }}
    >
      <div className="peer max-w-5xl space-y-6">{children}</div>
      <footer className="text-muted-foreground mt-8 border-t py-4 text-center text-xs peer-has-[[data-page-old]]:mb-36 md:peer-has-[[data-page-old]]:mb-32">
        {entitled ? DISCLAIMER : CREDIT}
      </footer>
    </AdminShell>
  );
}
