import type { Metadata } from "next";
import {
  openDocuments,
  uploadDocumentScreen,
} from "@/components/document-screens";
import { OrganisationPage } from "@/components/organisation-page";

export const metadata: Metadata = { title: "Upload a document" };

export const dynamic = "force-dynamic";

/** Upload one of the person's own documents, at `/<orgSlug>/me/documents/new`. */
export default async function UploadMyDocumentPage({
  params,
}: {
  params: Promise<{ orgSlug: string }>;
}) {
  const { orgSlug } = await params;
  const gate = await openDocuments(orgSlug, null, "/new");
  if (!gate.ready) {
    return gate.page;
  }
  return (
    <OrganisationPage account={gate.account}>
      {await uploadDocumentScreen(gate, null)}
    </OrganisationPage>
  );
}
