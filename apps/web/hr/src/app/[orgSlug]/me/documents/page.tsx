import type { Metadata } from "next";
import type { DocumentSearch } from "@/components/document-list";
import { DocumentsScreen } from "@/components/document-screens";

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
  return DocumentsScreen({ orgSlug, search: await searchParams, userId: null });
}
