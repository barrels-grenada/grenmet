import "server-only";
import { NextResponse } from "next/server";
import { getAuthConfig } from "@/lib/auth-config";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { isUuid } from "@/lib/page-query";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";

/** A stalled API must not hold a Worker request open. */
const API_TIMEOUT_MS = 10_000;

/**
 * Sends the browser to a short-lived storage link. The browser holds no API
 * token, so the route asks FastAPI with the session's token on every click;
 * FastAPI decides access and never gives out a standing link. A plain 404
 * covers a refusal or a missing document.
 */
export async function storageLinkResponse({
  apiPath,
  id,
  onConflict,
  orgSlug,
  scope,
}: {
  /** The API path under `/api/v1` for a checked id. */
  apiPath: (id: string) => string;
  id: string;
  /** Path to open instead when the API answers 409 (the document moved on). */
  onConflict?: string;
  orgSlug: string;
  scope: string;
}): Promise<NextResponse> {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ detail: "Not signed in" }, { status: 401 });
  }
  if (!isUuid(id)) {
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
      `${config.authApiBaseUrl}${config.authApiPrefix}${apiPath(id)}`,
      {
        headers: { authorization: `Bearer ${session.accessToken}` },
        redirect: "manual",
        cache: "no-store",
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
      }
    );
  } catch (error) {
    reportError(error, scope);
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
  if (response.status === 409 && onConflict) {
    return new NextResponse(null, {
      status: 303,
      headers: { "Cache-Control": "no-store", Location: onConflict },
    });
  }
  if (response.status !== 503) {
    // Expired token, malformed link or a server error: not a missing document.
    reportError(new Error(`${scope} answered ${response.status}`), scope);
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
