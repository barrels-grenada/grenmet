import type { Metadata } from "next";
import { UploadDocumentScreen } from "@/components/document-screens";

export const metadata: Metadata = { title: "Upload a document" };

export const dynamic = "force-dynamic";

/** Upload a document for somebody else, at `/<orgSlug>/documents/<userId>/new`. */
export default async function UploadStaffDocumentPage({
  params,
}: {
  params: Promise<{ orgSlug: string; userId: string }>;
}) {
  const { orgSlug, userId } = await params;
  return UploadDocumentScreen({ orgSlug, userId });
}
