import type { Metadata } from "next";
import type { DocumentSearch } from "@/components/document-list";
import { documentsScreen, openDocuments } from "@/components/document-screens";
import { OrganisationPage } from "@/components/organisation-page";

export const metadata: Metadata = { title: "My documents" };

export const dynamic = "force-dynamic";

interface MyDocumentsProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<DocumentSearch>;
}

/** The signed-in person's own documents at `/<orgSlug>/me/documents`. */
export default async function MyDocumentsPage({
  params,
  searchParams,
}: MyDocumentsProps) {
  const { orgSlug } = await params;
  const gate = await openDocuments(orgSlug, null);
  if (!gate.ready) {
    return gate.page;
  }
  return (
    <OrganisationPage account={gate.account}>
      {await documentsScreen(gate, null, await searchParams)}
    </OrganisationPage>
  );
}
