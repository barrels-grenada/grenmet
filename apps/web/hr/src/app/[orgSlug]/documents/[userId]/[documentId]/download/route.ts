import { hrDownloadDocument } from "@barrelsgd/api-client";
import type { NextRequest, NextResponse } from "next/server";
import { storageLinkResponse } from "@/lib/storage-link";

interface DownloadContext {
  params: Promise<{ orgSlug: string; documentId: string }>;
}

/** One document of a person whose documents the caller may see, from a short-lived storage link. */
export async function GET(
  _request: NextRequest,
  { params }: DownloadContext
): Promise<NextResponse> {
  const { orgSlug, documentId } = await params;
  return storageLinkResponse({
    ask: (client, id) =>
      hrDownloadDocument({ client, path: { document_id: id } }),
    id: documentId,
    orgSlug,
    scope: "hr-document-download",
  });
}
