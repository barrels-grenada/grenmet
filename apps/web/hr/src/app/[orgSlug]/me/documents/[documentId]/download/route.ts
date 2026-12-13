import { type NextRequest, NextResponse } from "next/server";
import { getAuthConfig } from "@/lib/auth-config";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

interface DownloadContext {
  params: Promise<{ orgSlug: string; documentId: string }>;
}

/**
 * Sends the browser to a short-lived storage link for one of the person's own
 * documents. The browser holds no API token, so this route asks FastAPI with
 * the session's token on every click; FastAPI decides access and never gives
 * out a standing link. A plain 404 covers every refusal.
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
      }
    );
  } catch (error) {
    reportError(error, "hr-document-download");
    return NextResponse.json(
      { detail: "Download unavailable" },
      { status: 503 }
    );
  }

  const location = response.headers.get("location");
  if (response.status === 307 && location) {
    let target: URL;
    try {
      target = new URL(location);
    } catch (error) {
      reportError(error, "hr-document-download");
      return NextResponse.json(
        { detail: "Download unavailable" },
        { status: 503 }
      );
    }
    if (target.protocol !== "https:" && target.protocol !== "http:") {
      return notFound();
    }
    const redirect = NextResponse.redirect(target, 307);
    redirect.headers.set("Cache-Control", "private, no-store");
    return redirect;
  }
  if (response.status === 503) {
    return NextResponse.json(
      { detail: "Download unavailable" },
      { status: 503 }
    );
  }
  return notFound();
}

function notFound(): NextResponse {
  return NextResponse.json({ detail: "Not found" }, { status: 404 });
}
