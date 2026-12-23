import type { NextRequest, NextResponse } from "next/server";
import { storageLinkResponse } from "@/lib/storage-link";

interface DownloadContext {
  params: Promise<{ orgSlug: string; versionId: string }>;
}

/**
 * Opens a document the person must read; the API records that they opened it.
 * When a newer version was put out meanwhile, back to the list that shows it.
 */
export async function GET(
  _request: NextRequest,
  { params }: DownloadContext
): Promise<NextResponse> {
  const { orgSlug, versionId } = await params;
  return storageLinkResponse({
    apiPath: (id) => `/hr/me/read-sign/${id}/download`,
    id: versionId,
    onConflict: `/${encodeURIComponent(orgSlug)}/me/read-and-sign`,
    orgSlug,
    scope: "hr-read-sign-open",
  });
}
