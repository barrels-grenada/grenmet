import "server-only";
import type { ClientInstance } from "@barrelsgd/api-client";
import { createFetch, toRequestInit } from "@barrelsgd/api-client";
import { NextResponse } from "next/server";
import { getAuthConfig } from "@/lib/auth-config";
import type { DownloadReason } from "@/lib/download-reason";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { isUuid } from "@/lib/page-query";
import { reportError } from "@/lib/report-error";
import type { HrSession } from "@/lib/session";
import { getSession } from "@/lib/session";

/** A stalled API must not hold a Worker request open. */
const API_TIMEOUT_MS = 10_000;

/**
 * Sends the browser to a short-lived storage link. The browser holds no API
 * token, so the route asks FastAPI with the session's token on every click;
 * FastAPI decides access and never gives out a standing link. A refusal and a
 * missing document answer alike: a plain 404, or with `backTo` that page with a
 * sentence (`DownloadNotice`), so nobody is left on a line of JSON.
 */
export async function storageLinkResponse({
  backTo,
  ...link
}: StorageLink & {
  /** The page the link is on: opened again with a sentence when there is no file. */
  backTo?: string;
}): Promise<NextResponse> {
  const response = await openStorageLink(link);
  if (!backTo || response.headers.has("location")) {
    return response;
  }
  return backWithReason(
    backTo,
    DOWNLOAD_REASONS[response.status] ?? "unavailable"
  );
}

/** Back to the page that offers the file, which says why it did not open. */
export function backWithReason(
  backTo: string,
  reason: DownloadReason
): NextResponse {
  return new NextResponse(null, {
    status: 303,
    headers: {
      "Cache-Control": "no-store",
      Location: `${backTo}?download=${reason}`,
    },
  });
}

/** What the page says; without a session the page itself sends to sign-in. */
const DOWNLOAD_REASONS: Record<number, DownloadReason | undefined> = {
  404: "missing",
  409: "replaced",
};

interface StorageLink {
  /** The generated download operation, called with a checked id. */
  ask: (client: ClientInstance, id: string) => PromiseLike<unknown>;
  id: string;
  orgSlug: string;
  scope: string;
  /** The session that the caller has read already; without it, it is read here. */
  session?: HrSession | null;
}

/** The prefix written into every generated operation. */
const GENERATED_PREFIX = "/api/v1/";

/**
 * The API's answer itself. `requestApiClient` makes an error of a redirect and
 * drops its address, which is what a download needs, so this client keeps the
 * answer and gives the operation an empty one.
 */
async function askForLink(
  accessToken: string,
  ask: (client: ClientInstance) => PromiseLike<unknown>
): Promise<Response> {
  const config = getAuthConfig();
  const answers: Response[] = [];
  await ask(
    createFetch({
      baseURL: config.authApiBaseUrl,
      headers: { authorization: `Bearer ${accessToken}` },
      transport: async (resolved) => {
        const url = resolved.url.replace(
          `${config.authApiBaseUrl}${GENERATED_PREFIX}`,
          `${config.authApiBaseUrl}${config.authApiPrefix}/`
        );
        answers.push(
          await fetch(url, {
            ...toRequestInit(resolved),
            cache: "no-store",
            redirect: "manual",
            signal: AbortSignal.timeout(API_TIMEOUT_MS),
          })
        );
        return new Response(null, { status: 204 });
      },
    })
  );
  const [answer] = answers;
  if (!answer) {
    throw new Error("The download was not asked for");
  }
  return answer;
}

async function openStorageLink({
  ask,
  id,
  orgSlug,
  scope,
  session: known,
}: StorageLink): Promise<NextResponse> {
  const session = known === undefined ? await getSession() : known;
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

  let response: Response;
  try {
    response = await askForLink(session.accessToken, (client) =>
      ask(client, id)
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
    // 303: also after a form, the file is asked for with a GET.
    const redirect = NextResponse.redirect(target, 303);
    redirect.headers.set("Cache-Control", "private, no-store");
    return redirect;
  }
  if (response.status === 404 || response.status === 403) {
    return notFound();
  }
  if (response.status === 409) {
    return NextResponse.json(
      { detail: "There is a newer version" },
      { status: 409, headers: { "Cache-Control": "no-store" } }
    );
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
