import type { Metadata } from "next";
import { EditDocumentScreen } from "@/components/document-screens";

export const metadata: Metadata = { title: "Change a document" };

export const dynamic = "force-dynamic";

/** Correct or archive somebody else's document, at `/<orgSlug>/documents/<userId>/<documentId>`. */
export default async function StaffDocumentPage({
  params,
}: {
  params: Promise<{ documentId: string; orgSlug: string; userId: string }>;
}) {
  const { documentId, orgSlug, userId } = await params;
  return EditDocumentScreen({ documentId, orgSlug, userId });
}
