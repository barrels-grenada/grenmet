import { getAuthConfig } from "@/lib/auth-config";
import { parseDays, rangeFor } from "@/lib/org-analytics-range";
import { ORGANISATION_ID } from "@/lib/org-rewards-options";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";

/**
 * CSV of an organisation's daily totals. Only proxies the API's export with the
 * member's own token; the counts, the small-count rule and the access check
 * live in FastAPI. Counts only, so the file holds no personal data.
 */
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ organisationId: string }>;
}

export async function GET(request: Request, { params }: Context) {
  const { organisationId } = await params;
  if (!ORGANISATION_ID.test(organisationId)) {
    return new Response("Not found", { status: 404 });
  }
  const session = await getSession();
  if (!session) return new Response("Sign in to download", { status: 401 });
  const days = parseDays(
    new URL(request.url).searchParams.get("days") ?? undefined
  );
  const { end, start } = rangeFor(days, new Date());
  const config = getAuthConfig();
  try {
    const upstream = await fetch(
      `${config.authApiBaseUrl}${config.authApiPrefix}/analytics/org/export?start=${start}&end=${end}`,
      {
        cache: "no-store",
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          "X-Barrels-Organisation": organisationId,
        },
        signal: AbortSignal.timeout(10_000),
      }
    );
    if (!upstream.ok) {
      return new Response("Not available", {
        headers: { "Cache-Control": "no-store" },
        status:
          upstream.status === 403 || upstream.status === 404
            ? upstream.status
            : 502,
      });
    }
    return new Response(await upstream.text(), {
      headers: {
        "Cache-Control": "no-store",
        "Content-Disposition": `attachment; filename="analytics-${start}-${end}.csv"`,
        "Content-Type": "text/csv; charset=utf-8",
      },
    });
  } catch (error) {
    reportError(error, "org-analytics-export");
    return new Response("Unavailable", { status: 502 });
  }
}
