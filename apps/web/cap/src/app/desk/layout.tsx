import { StaffShell } from "@barrelsgd/gms/components/staff-shell";
import { MAIN_CONTENT_ID } from "@barrelsgd/ui/components/ui/skip-link";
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

/**
 * The staff warning desk's chrome: the GMS staff shell shared with GMS Pro
 * (`@barrelsgd/gms`, #4376). Each page checks the gate itself (layouts and
 * pages render in parallel); this only shows who is signed in. Signed-out
 * visitors (the sign-in page) get a bare frame with no menu.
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

  return (
    <>
      <DeskApiClient />
      <StaffShell
        contentClassName="max-w-6xl"
        email={gate.status === "staff" ? gate.name : gate.email}
        headerText="Warning desk"
        homeHref="/desk"
        navGroups={
          gate.status === "staff" ? deskNavGroups(gate.permissions) : []
        }
        navLabel="Desk"
        title="GMS warning desk"
      >
        {children}
      </StaffShell>
    </>
  );
}
