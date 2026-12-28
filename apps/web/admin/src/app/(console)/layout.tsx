import { ConsoleShell } from "@/components/console-shell";
import { PlainPage } from "@/components/plain-page";
import { StaffOnly } from "@/components/staff-only";
import { getSectionGate } from "@/lib/staff-gate";

// Every page re-checks the gate itself: layouts and pages render in parallel,
// so the shell alone must never be what protects data.
export const dynamic = "force-dynamic";

/**
 * The console sits in the shared admin shell (ADR-0068, docs/design/admin.md):
 * sidebar with grouped navigation, top bar, and the signed-in person with Sign
 * out. A person who is not staff gets the plain refusal, with no navigation.
 */
export default async function ConsoleLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const gate = await getSectionGate("/");
  // The page sends the person to sign in, with its own address to come back to.
  if (gate.status === "signed-out") return children;
  if (gate.status !== "staff") {
    return (
      <PlainPage>
        <StaffOnly account={gate.userId} email={gate.email} />
      </PlainPage>
    );
  }

  return (
    <ConsoleShell
      account={gate.userId}
      email={gate.email}
      holder={gate}
      name={gate.name}
    >
      {children}
    </ConsoleShell>
  );
}
