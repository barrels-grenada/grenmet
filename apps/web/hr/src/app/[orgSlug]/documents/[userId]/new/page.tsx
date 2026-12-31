import type { Metadata } from "next";
import {
  openDocuments,
  uploadDocumentScreen,
} from "@/components/document-screens";
import { OrganisationPage } from "@/components/organisation-page";

export const metadata: Metadata = { title: "Upload a document" };

export const dynamic = "force-dynamic";

/** Upload a document for somebody else, at `/<orgSlug>/documents/<userId>/new`. */
export default async function UploadStaffDocumentPage({
  params,
}: {
  params: Promise<{ orgSlug: string; userId: string }>;
}) {
  const { orgSlug, userId } = await params;
  const gate = await openDocuments(orgSlug, userId, "/new");
  if (!gate.ready) {
    return gate.page;
  }
  return (
    <OrganisationPage account={gate.account}>
      {await uploadDocumentScreen(gate, userId)}
    </OrganisationPage>
  );
}
