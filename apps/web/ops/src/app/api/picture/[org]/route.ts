import { NextResponse } from "next/server";
import { loadPicture } from "@/lib/load-picture";
import { redactForWall } from "@/lib/picture";
import { getSessionForPoll } from "@/lib/session";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/** What the Now view polls: the picture for `/<org>`, or why there is none. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  const session = await getSessionForPoll();
  if (!session) {
    return NextResponse.json(
      { error: "signed-out" },
      { headers: NO_STORE, status: 401 }
    );
  }
  const { org } = await params;
  const result = await loadPicture(session.accessToken, org);
  switch (result.kind) {
    case "ok":
      return NextResponse.json(
        new URL(request.url).searchParams.get("wall") === "1"
          ? redactForWall(result.picture)
          : result.picture,
        { headers: NO_STORE }
      );
    case "signed-out":
      return NextResponse.json(
        { error: result.kind },
        { headers: NO_STORE, status: 401 }
      );
    case "no-access":
      return NextResponse.json(
        { error: result.kind },
        { headers: NO_STORE, status: 403 }
      );
    case "not-found":
      return NextResponse.json(
        { error: result.kind },
        { headers: NO_STORE, status: 404 }
      );
    default:
      return NextResponse.json(
        { error: result.kind },
        { headers: NO_STORE, status: 502 }
      );
  }
}
