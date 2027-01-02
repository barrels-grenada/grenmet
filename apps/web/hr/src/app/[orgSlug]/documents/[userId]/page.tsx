import type { Metadata } from "next";
import type { DocumentSearch } from "@/components/document-list";
import { documentsScreen, openDocuments } from "@/components/document-screens";
import { OrganisationPage } from "@/components/organisation-page";

export const metadata: Metadata = { title: "Staff documents" };

export const dynamic = "force-dynamic";

interface StaffDocumentsProps {
  params: Promise<{ orgSlug: string; userId: string }>;
  searchParams: Promise<DocumentSearch>;
}

/** One person's documents for HR and supervisors, at `/<orgSlug>/documents/<userId>`. */
export default async function PersonDocumentsPage({
  params,
  searchParams,
}: StaffDocumentsProps) {
  const { orgSlug, userId } = await params;
  const gate = await openDocuments(orgSlug, userId);
  if (!gate.ready) {
    return gate.page;
  }
  return (
    <OrganisationPage account={gate.account}>
      {await documentsScreen(gate, userId, await searchParams)}
    </OrganisationPage>
  );
}
