import { listMyOrganisations } from "@/lib/api";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Can an open weather page be drawn again now? It makes the two calls every
 * such page starts with and answers with a status only, never data. An ended
 * session is a yes: the refresh then shows the way to sign in.
 */
export async function GET() {
  try {
    const session = await getSession();
    if (session) await listMyOrganisations(session.accessToken);
    return new Response(null, { headers: NO_STORE, status: 204 });
  } catch (error) {
    reportError(error, "gmsdash-refresh-check");
    return new Response(null, { headers: NO_STORE, status: 503 });
  }
}
