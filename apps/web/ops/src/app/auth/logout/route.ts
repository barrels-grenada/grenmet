import {
  browserSignOutResponse,
  refuseSignOutOfOther,
} from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";
import { getAuthConfig, getSignedOutUrl } from "@/lib/auth-config";
import {
  DRAFT_COOKIES,
  DRAFT_COOKIES_SECURE,
  DRAFT_PATH_COOKIE,
  LOG_DRAFT_COOKIES,
  LOG_DRAFT_PATH_COOKIE,
} from "@/lib/draft";
import { HANDOVER_LIST_PATH, LOG_PAGE_PATH } from "@/lib/notice";
import { reportError } from "@/lib/report-error";
import { isSameOrigin } from "@/lib/request-guards";

const CLEARED = { maxAge: 0, secure: DRAFT_COOKIES_SECURE };

/** Ends the sign-in of this browser, every staff app included; other devices stay signed in. */
export async function POST(request: Request): Promise<NextResponse> {
  // A page on another *.barrels.gd host must not be able to sign a user out.
  if (!isSameOrigin(request.headers)) {
    return new NextResponse("This request did not come from Ops.", {
      status: 403,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  const config = getAuthConfig();
  const refused = await refuseSignOutOfOther(config, request);
  if (refused) return refused;
  const response = await browserSignOutResponse(config, {
    // Also logged until the Worker has its Sentry key. Nothing about the session.
    reportError: (error, area) => {
      process.stderr.write(`${area} sign-out was not confirmed\n`);
      reportError(error, area);
    },
    signedOutUrl: getSignedOutUrl(),
  });
  clearDraft(
    request,
    response,
    DRAFT_PATH_COOKIE,
    DRAFT_COOKIES,
    HANDOVER_LIST_PATH
  );
  clearDraft(
    request,
    response,
    LOG_DRAFT_PATH_COOKIE,
    LOG_DRAFT_COOKIES,
    LOG_PAGE_PATH
  );
  return response;
}

/** A refused form's text must not wait for the next person at a shared desk. */
function clearDraft(
  request: Request,
  response: NextResponse,
  marker: string,
  chunks: string[],
  validPath: RegExp
) {
  const header = request.headers.get("cookie") ?? "";
  const found = header
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${marker}=`));
  if (!found) return;
  response.cookies.set(marker, "", { ...CLEARED, path: "/" });
  let path: string;
  try {
    path = decodeURIComponent(found.slice(marker.length + 1));
  } catch {
    return;
  }
  if (!validPath.test(path)) return;
  for (const name of chunks) {
    response.cookies.set(name, "", { ...CLEARED, path });
  }
}
