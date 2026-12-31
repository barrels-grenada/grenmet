import type { Metadata } from "next";
import {
  editDocumentScreen,
  openDocuments,
} from "@/components/document-screens";
import { OrganisationPage } from "@/components/organisation-page";

export const metadata: Metadata = { title: "Change a document" };

export const dynamic = "force-dynamic";

/** Correct or archive a document that the person uploaded, at `/<orgSlug>/me/documents/<documentId>`. */
export default async function MyDocumentPage({
  params,
}: {
  params: Promise<{ documentId: string; orgSlug: string }>;
}) {
  const { documentId, orgSlug } = await params;
  const gate = await openDocuments(orgSlug, null, `/${documentId}`);
  if (!gate.ready) {
    return gate.page;
  }
  return (
    <OrganisationPage account={gate.account}>
      {await editDocumentScreen(gate, null, documentId)}
    </OrganisationPage>
  );
}
