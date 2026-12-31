import { NextResponse } from "next/server";
import { fetchReportPdf } from "@/lib/reports";
import { getSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const NO_STORE = "private, no-store";
const VERSION = /^[1-9]\d{0,4}$/u;

/** Download a sent report as PDF. FastAPI checks `opslog.reports.read` and renders it. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ org: string; id: string }> }
) {
  const { org, id } = await params;
  const asked = new URL(request.url).searchParams.get("version") ?? "";
  const version = VERSION.test(asked) ? Number(asked) : undefined;
  const session = await getSession();
  const result = session
    ? await fetchReportPdf(session.accessToken, org, id, version)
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
        'attachment; filename="daily-report.pdf"',
      "Content-Type": "application/pdf",
    },
  });
}
