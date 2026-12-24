import { hrDownloadMyReadSignDocument } from "@barrelsgd/api-client";
import type { NextRequest, NextResponse } from "next/server";
import { storageLinkResponse } from "@/lib/storage-link";

interface DownloadContext {
  params: Promise<{ orgSlug: string; versionId: string }>;
}

/**
 * Opens a document the person must read; the API records that they opened it.
 * When it does not open, back to the list with the reason.
 */
export async function GET(
  _request: NextRequest,
  { params }: DownloadContext
): Promise<NextResponse> {
  const { orgSlug, versionId } = await params;
  return storageLinkResponse({
    ask: (client, id) =>
      hrDownloadMyReadSignDocument({ client, path: { version_id: id } }),
    id: versionId,
    backTo: `/${encodeURIComponent(orgSlug)}/me/read-and-sign`,
    orgSlug,
    scope: "hr-read-sign-open",
  });
}
