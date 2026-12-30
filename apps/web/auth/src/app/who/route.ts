import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { isHeaderSite } from "@/lib/header-sites";
import { personInHeader } from "@/lib/person-in-header";
import { reportError } from "@/lib/report-error";

/**
 * Who is signed in, for the top bar of the static Barrels sites (ADR-0087).
 *
 * The browser sends this host's own cookie, because those sites are the same
 * site as this one; the cookie itself never leaves this host. Only the exact
 * origins of `header-sites.ts` may read the answer, and it holds no more than a
 * top bar shows. It is no activity, and it never changes or clears a session.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    Vary: "Origin, Cookie",
  });
  const origin = request.headers.get("origin");
  if (!isHeaderSite(origin)) {
    return NextResponse.json({ person: null }, { headers, status: 403 });
  }
  headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Access-Control-Allow-Credentials", "true");
  try {
    return NextResponse.json({ person: await personInHeader() }, { headers });
  } catch (error) {
    reportError(error, "who-is-signed-in");
    return NextResponse.json({ person: null }, { headers, status: 503 });
  }
}
