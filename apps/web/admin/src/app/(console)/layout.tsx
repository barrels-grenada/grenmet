import { ConsoleShell } from "@/components/console-shell";
import { PlainPage } from "@/components/plain-page";
import { StaffOnly } from "@/components/staff-only";
import { requireGate } from "@/lib/staff-gate";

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
  const gate = await requireGate();
  if (gate.status !== "staff") {
    return (
      <PlainPage>
        <StaffOnly email={gate.email} />
      </PlainPage>
    );
  }

  return (
    <ConsoleShell email={gate.email} holder={gate} name={gate.name}>
      {children}
    </ConsoleShell>
  );
}
