import { StaffShell } from "@barrelsgd/gms/components/staff-shell";
import type { ReactNode } from "react";
import { NAV_GROUPS } from "./nav-items";

/**
 * The signed-in shell: the shared GMS staff shell (`@barrelsgd/gms`, also used
 * by the CAP warning desk) with GMS Pro's navigation. Signed-out visitors never
 * reach it.
 */
export function AppShell({
  children,
  email,
}: {
  readonly children: ReactNode;
  readonly email: string;
}) {
  return (
    <StaffShell
      email={email}
      footer="A Grenada Meteorological Service client service, built by Barrels Grenada. Model guidance is not an official forecast."
      headerText="Model guidance for Grenada forecasters"
      homeHref="/"
      navGroups={NAV_GROUPS}
      navLabel="GMS Dashboard"
      title="GMS Dashboard"
    >
      {children}
    </StaffShell>
  );
}
