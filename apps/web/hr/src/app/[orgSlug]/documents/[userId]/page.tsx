import type { Metadata } from "next";
import type { DocumentSearch } from "@/components/document-list";
import { DocumentsScreen } from "@/components/document-screens";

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
  return DocumentsScreen({ orgSlug, search: await searchParams, userId });
}
