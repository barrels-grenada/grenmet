import { handleAction } from "@/lib/action-route";
import { reportIncident } from "@/lib/actions";
import { incidentFormSchema } from "@/lib/inputs";

export const dynamic = "force-dynamic";

/** Report and open an incident from the Now view. */
export function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  return handleAction(
    request,
    params,
    incidentFormSchema,
    "incident",
    reportIncident
  );
}
