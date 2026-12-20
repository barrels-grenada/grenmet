import { AdminShell } from "@barrelsgd/admin-kit/components/admin-shell";
import { Logo } from "@barrelsgd/gms/components/logo";
import { PreferencesStoreProvider } from "@barrelsgd/theme/components/preferences-provider";
import { ThemeBootScript } from "@barrelsgd/theme/components/theme-boot";
import { PREFERENCE_DEFAULTS } from "@barrelsgd/theme/lib/preferences-config";
import {
  MAIN_CONTENT_ID,
  SkipLink,
} from "@barrelsgd/ui/components/ui/skip-link";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { DeskApiClient } from "@/components/desk/api-client";
import { getDeskGate } from "@/lib/desk/gate";
import { deskNavGroups } from "@/lib/desk/nav";

export const metadata: Metadata = {
  robots: { follow: false, index: false },
  title: { default: "Warning desk", template: "%s | Warning desk" },
};

// The desk is light only (the GMS palette has no dark values yet), so the
// boot script and the store start in light mode and the switch is hidden.
const DESK_DEFAULTS = { navbar_style: "sticky", theme_mode: "light" } as const;

/**
 * The staff warning desk's chrome: the shared admin shell (`@barrelsgd/admin-kit`,
 * ADR-0068) in the GMS palette from the app's globals. The shell and its
 * preferences are mounted here, not in the root layout, so the public pages
 * stay cookie-free and edge-cacheable. Each page checks the gate itself
 * (layouts and pages render in parallel); this only shows who is signed in.
 * Signed-out visitors (the sign-in page) get a bare frame with no menu.
 */
export default async function DeskLayout({
  children,
}: {
  children: ReactNode;
}) {
  const gate = await getDeskGate();

  if (gate.status === "signed-out") {
    return (
      <>
        <DeskApiClient />
        <SkipLink />
        <header className="bg-card border-b">
          <div className="mx-auto flex max-w-6xl items-center px-4 py-3">
            <Link
              className="inline-flex min-h-11 items-center font-semibold"
              href="/desk"
            >
              GMS warning desk
            </Link>
          </div>
        </header>
        <main
          className="mx-auto w-full max-w-6xl flex-1 p-4 outline-none md:p-6"
          id={MAIN_CONTENT_ID}
          tabIndex={-1}
        >
          {children}
        </main>
      </>
    );
  }

  const email = gate.email;
  const name = gate.status === "staff" ? gate.name : gate.email;
  const mark = (
    <Logo
      alt="Grenada Meteorological Service"
      className="h-7 w-auto"
      variant="monogram"
    />
  );

  return (
    <>
      <DeskApiClient />
      <ThemeBootScript defaults={DESK_DEFAULTS} />
      <PreferencesStoreProvider
        contentLayout={PREFERENCE_DEFAULTS.content_layout}
        font={PREFERENCE_DEFAULTS.font}
        navbarStyle={DESK_DEFAULTS.navbar_style}
        themeMode={DESK_DEFAULTS.theme_mode}
        themePreset={PREFERENCE_DEFAULTS.theme_preset}
      >
        <AdminShell
          brand={{
            collapsedLogo: mark,
            href: "/desk",
            logo: mark,
            name: "GMS warning desk",
          }}
          layoutControls={false}
          navigation={
            gate.status === "staff" ? deskNavGroups(gate.permissions) : []
          }
          themeSwitcher={false}
          user={{ signOut: { action: "/auth/logout" }, user: { email, name } }}
        >
          <div className="mx-auto w-full max-w-6xl">{children}</div>
        </AdminShell>
      </PreferencesStoreProvider>
    </>
  );
}
