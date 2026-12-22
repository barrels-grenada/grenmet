import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getAuthConfig } from "@/lib/auth-config";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";

/** A stalled API must not hold a Worker request open. */
const API_TIMEOUT_MS = 10_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

interface DownloadContext {
  params: Promise<{ orgSlug: string; documentId: string }>;
}

/**
 * Sends the browser to a short-lived storage link for one of the person's own
 * documents. The browser holds no API token, so this route asks FastAPI with
 * the session's token on every click; FastAPI decides access and never gives
 * out a standing link. A plain 404 covers a refusal or a missing document.
 */
export async function GET(
  _request: NextRequest,
  { params }: DownloadContext
): Promise<NextResponse> {
  const { orgSlug, documentId } = await params;
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ detail: "Not signed in" }, { status: 401 });
  }
  if (!UUID.test(documentId)) {
    return notFound();
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return notFound();
  }

  const config = getAuthConfig();
  let response: Response;
  try {
    response = await fetch(
      `${config.authApiBaseUrl}${config.authApiPrefix}/hr/documents/${documentId}/download`,
      {
        headers: { authorization: `Bearer ${session.accessToken}` },
        redirect: "manual",
        cache: "no-store",
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
      }
    );
  } catch (error) {
    reportError(error, "hr-document-download");
    return NextResponse.json(
      { detail: "Download unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  const target = storageUrl(response.headers.get("location"));
  if (response.status === 307 && target) {
    const redirect = NextResponse.redirect(target, 307);
    redirect.headers.set("Cache-Control", "private, no-store");
    return redirect;
  }
  if (response.status === 404 || response.status === 403) {
    return notFound();
  }
  if (response.status !== 503) {
    // Expired token, malformed link or a server error: not a missing document.
    reportError(
      new Error(`HR document download answered ${response.status}`),
      "hr-document-download"
    );
  }
  return NextResponse.json(
    { detail: "Download unavailable" },
    {
      status: response.status === 401 ? 401 : 503,
      headers: { "Cache-Control": "no-store" },
    }
  );
}

/** Only an absolute https link is followed. */
function storageUrl(location: string | null): string | null {
  if (!location) {
    return null;
  }
  try {
    const url = new URL(location);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function notFound(): NextResponse {
  return NextResponse.json({ detail: "Not found" }, { status: 404 });
}
