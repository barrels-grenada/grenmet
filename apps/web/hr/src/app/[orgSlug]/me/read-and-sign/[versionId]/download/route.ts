import { hrDownloadMyReadSignDocument } from "@barrelsgd/api-client";
import { isSameOrigin } from "@barrelsgd/auth/server";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { pageAccountRefusal } from "@/lib/page-account";
import { getSession } from "@/lib/session";
import { backWithReason, storageLinkResponse } from "@/lib/storage-link";

interface DownloadContext {
  params: Promise<{ orgSlug: string; versionId: string }>;
}

const listOf = (orgSlug: string) =>
  `/${encodeURIComponent(orgSlug)}/me/read-and-sign`;

/** The posted form; an empty one names nobody and is refused. */
async function postedForm(request: Request): Promise<FormData> {
  try {
    return await request.formData();
  } catch {
    return new FormData();
  }
}

/**
 * Opens a document the person must read; the API records that they opened it. So it
 * is a form that names the account of its page, and it opens nothing for anybody
 * else. When it does not open, back to the list with the reason.
 */
export async function POST(
  request: NextRequest,
  { params }: DownloadContext
): Promise<NextResponse> {
  if (!isSameOrigin(request.headers)) {
    return new NextResponse("This request did not come from this app.", {
      headers: { "Cache-Control": "private, no-store" },
      status: 403,
    });
  }
  const { orgSlug, versionId } = await params;
  const backTo = listOf(orgSlug);
  const data = await postedForm(request);
  // The same session gives the account to compare and the token to open with.
  const session = await getSession();
  if (session && pageAccountRefusal(data, session)) {
    return backWithReason(backTo, "account");
  }
  return storageLinkResponse({
    ask: (client, id) =>
      hrDownloadMyReadSignDocument({ client, path: { version_id: id } }),
    id: versionId,
    backTo,
    orgSlug,
    scope: "hr-read-sign-open",
    session,
  });
}

/** A saved address opens nothing by itself: it leads to the list, where the form is. */
export async function GET(
  _request: NextRequest,
  { params }: DownloadContext
): Promise<NextResponse> {
  const { orgSlug } = await params;
  return backWithReason(listOf(orgSlug), "again");
}
