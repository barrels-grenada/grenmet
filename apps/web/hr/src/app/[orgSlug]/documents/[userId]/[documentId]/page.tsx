import type { Metadata } from "next";
import {
  editDocumentScreen,
  openDocuments,
} from "@/components/document-screens";
import { OrganisationPage } from "@/components/organisation-page";

export const metadata: Metadata = { title: "Change a document" };

export const dynamic = "force-dynamic";

/** Correct or archive somebody else's document, at `/<orgSlug>/documents/<userId>/<documentId>`. */
export default async function StaffDocumentPage({
  params,
}: {
  params: Promise<{ documentId: string; orgSlug: string; userId: string }>;
}) {
  const { documentId, orgSlug, userId } = await params;
  const gate = await openDocuments(orgSlug, userId, `/${documentId}`);
  if (!gate.ready) {
    return gate.page;
  }
  return (
    <OrganisationPage account={gate.account}>
      {await editDocumentScreen(gate, userId, documentId)}
    </OrganisationPage>
  );
}
