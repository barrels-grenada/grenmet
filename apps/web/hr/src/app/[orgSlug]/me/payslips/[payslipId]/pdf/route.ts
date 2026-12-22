import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getAuthConfig } from "@/lib/auth-config";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";

/** A stalled API must not hold a Worker request open. */
const API_TIMEOUT_MS = 10_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

interface PdfContext {
  params: Promise<{ orgSlug: string; payslipId: string }>;
}

/**
 * Streams one payslip PDF. The browser holds no API token, so this route asks
 * FastAPI with the session token on every click; FastAPI checks the owner (or
 * organisation-wide payroll authority), the two-step-verified session and its
 * download rate limit. Nothing is cached or sniffed.
 */
export async function GET(
  _request: NextRequest,
  { params }: PdfContext
): Promise<NextResponse> {
  const { orgSlug, payslipId } = await params;
  const session = await getSession();
  if (!session) {
    return fail(401, "Not signed in");
  }
  if (!UUID.test(payslipId)) {
    return fail(404, "Not found");
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state !== "granted") {
    return fail(404, "Not found");
  }

  const config = getAuthConfig();
  let response: Response;
  // The deadline covers only the wait for the response headers; it is cleared
  // before the PDF body streams so a slow download is not cut off.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  try {
    response = await fetch(
      `${config.authApiBaseUrl}${config.authApiPrefix}/hr/payroll/payslips/${payslipId}/pdf`,
      {
        headers: { authorization: `Bearer ${session.accessToken}` },
        cache: "no-store",
        signal: controller.signal,
      }
    );
  } catch (error) {
    clearTimeout(timer);
    reportError(error, "hr-payslip-pdf");
    return NextResponse.json(
      { detail: "Download unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
  clearTimeout(timer);

  if (response.status === 200 && response.body) {
    const headers = new Headers({
      "Content-Type": "application/pdf",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition":
        response.headers.get("content-disposition") ??
        'attachment; filename="payslip.pdf"',
    });
    return new NextResponse(response.body, { status: 200, headers });
  }
  if (response.status === 404 || response.status === 403) {
    return fail(404, "Not found");
  }
  if (response.status === 429) {
    return fail(429, "Too many downloads; wait a minute and try again");
  }
  if (response.status !== 503) {
    reportError(
      new Error(`HR payslip PDF answered ${response.status}`),
      "hr-payslip-pdf"
    );
  }
  return fail(response.status === 401 ? 401 : 503, "Download unavailable");
}

function fail(status: number, detail: string): NextResponse {
  return NextResponse.json({ detail }, { status });
}
