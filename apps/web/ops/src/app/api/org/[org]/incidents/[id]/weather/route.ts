import { handleAction } from "@/lib/action-route";
import { setIncidentWeather } from "@/lib/actions";
import { weatherFormSchema } from "@/lib/inputs";

export const dynamic = "force-dynamic";

/** Put the weather report of its time on an incident: looked up, or as typed. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; id: string }> }
) {
  const { org, id } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    weatherFormSchema,
    "weather",
    (token, slug, input) => setIncidentWeather(token, slug, id, input),
    `/${encodeURIComponent(org)}/incidents/${encodeURIComponent(id)}`
  );
}
