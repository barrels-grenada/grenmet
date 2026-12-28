import type { Metadata } from "next";
import { Suspense } from "react";
import { MailingListsSection } from "@/components/mailing-lists/mailing-list-sections";
import { PageHeader } from "@/components/page-header";
import { StaffOnly } from "@/components/staff-only";
import { requireGate } from "@/lib/staff-gate";

export const metadata: Metadata = { title: "Mailing lists" };
export const dynamic = "force-dynamic";

export default async function MailingListsPage() {
  const gate = await requireGate("/mailing-lists");
  if (gate.status !== "staff")
    return <StaffOnly account={gate.userId} email={gate.email} />;
  return (
    <>
      <PageHeader
        description="Every mailing list and Notify me list, with how many people signed up. Open a list to see who; that read is recorded in the audit log."
        title="Mailing lists"
      />
      <Suspense
        fallback={
          <p className="text-muted-foreground text-sm">
            Loading mailing lists…
          </p>
        }
      >
        <MailingListsSection accessToken={gate.accessToken} />
      </Suspense>
    </>
  );
}
