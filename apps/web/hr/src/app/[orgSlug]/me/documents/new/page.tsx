import type { Metadata } from "next";
import { UploadDocumentScreen } from "@/components/document-screens";

export const metadata: Metadata = { title: "Upload a document" };

export const dynamic = "force-dynamic";

/** Upload one of the person's own documents, at `/<orgSlug>/me/documents/new`. */
export default async function UploadMyDocumentPage({
  params,
}: {
  params: Promise<{ orgSlug: string }>;
}) {
  const { orgSlug } = await params;
  return UploadDocumentScreen({ orgSlug, userId: null });
}
