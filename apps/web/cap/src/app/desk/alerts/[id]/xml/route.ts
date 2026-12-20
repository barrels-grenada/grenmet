import { isAuthApiError } from "@barrelsgd/auth";
import { getAlertXml } from "@/lib/desk/api";
import { getDeskGate } from "@/lib/desk/gate";
import { reportError } from "@/lib/report-error";

/**
 * The CAP XML of one alert for the signed-in desk, whatever its status. The
 * public feed serves Actual alerts only, so Exercise and Test alerts would 404
 * there. Validate and proxy only: FastAPI checks `cap.alert.read`; the token is
 * added on the server.
 */
export const dynamic = "force-dynamic";

const NO_STORE = "private, no-store";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function refuse(status: number, detail: string): Response {
  return new Response(detail, {
    headers: {
      "Cache-Control": NO_STORE,
      "Content-Type": "text/plain; charset=utf-8",
    },
    status,
  });
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
  const { id } = await params;
  if (!UUID.test(id)) return refuse(404, "Alert not found.");
  const gate = await getDeskGate();
  if (gate.status === "signed-out") {
    return refuse(401, "Sign in to the warning desk.");
  }
  if (gate.status === "refused" || !gate.permissions.read) {
    return refuse(403, "This account does not hold cap.alert.read.");
  }
  try {
    const upstream = await getAlertXml(gate.accessToken, id);
    return new Response(upstream.body, {
      headers: {
        "Cache-Control": NO_STORE,
        "Content-Type": "application/xml; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (isAuthApiError(error) && [401, 403, 404].includes(error.status)) {
      return refuse(error.status, error.message);
    }
    reportError(error, "cap-desk-alert-xml");
    return refuse(502, "The warning service did not answer.");
  }
}
