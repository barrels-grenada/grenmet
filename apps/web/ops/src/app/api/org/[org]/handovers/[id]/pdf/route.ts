import { NextResponse } from "next/server";
import { fetchHandoverPdf } from "@/lib/handover";
import { getSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const NO_STORE = "private, no-store";

/** Download a handover as PDF. FastAPI checks `opslog.entries.read` and renders it. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ org: string; id: string }> }
) {
  const { org, id } = await params;
  const session = await getSession();
  const result = session
    ? await fetchHandoverPdf(session.accessToken, org, id)
    : 401;
  if (typeof result === "number") {
    return new NextResponse("The PDF could not be made.", {
      headers: { "Cache-Control": NO_STORE },
      status: result,
    });
  }
  return new NextResponse(result.body, {
    headers: {
      "Cache-Control": NO_STORE,
      "Content-Disposition":
        result.headers.get("content-disposition") ??
        'attachment; filename="shift-handover.pdf"',
      "Content-Type": "application/pdf",
    },
  });
}
