import { handleAction } from "@/lib/action-route";
import { logAirportSchema, setLogAirport } from "@/lib/log-airports";

export const dynamic = "force-dynamic";

/** Set the airport of a log. FastAPI checks `opslog.settings.manage`. */
export function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; logId: string }> }
) {
  return params.then(({ org, logId }) =>
    handleAction(
      request,
      params,
      logAirportSchema,
      "log-airport",
      (token, slug, input) => setLogAirport(token, slug, logId, input),
      `/${encodeURIComponent(org)}/log/airports`
    )
  );
}
