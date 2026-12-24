import { hrDownloadReadSignDocument } from "@barrelsgd/api-client";
import type { NextRequest, NextResponse } from "next/server";
import { storageLinkResponse } from "@/lib/storage-link";

interface DownloadContext {
  params: Promise<{ orgSlug: string; documentId: string }>;
}

/** The newest file for HR or a manager. Does not count as opening it to confirm. */
export async function GET(
  _request: NextRequest,
  { params }: DownloadContext
): Promise<NextResponse> {
  const { orgSlug, documentId } = await params;
  return storageLinkResponse({
    backTo: `/${encodeURIComponent(orgSlug)}/read-and-sign/${encodeURIComponent(documentId)}`,
    ask: (client, id) =>
      hrDownloadReadSignDocument({ client, path: { document_id: id } }),
    id: documentId,
    orgSlug,
    scope: "hr-read-sign-download",
  });
}
