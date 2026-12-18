import { handleAction } from "@/lib/action-route";
import { recordIncidentAction } from "@/lib/actions";
import { actionFormSchema } from "@/lib/inputs";

export const dynamic = "force-dynamic";

/** Record a response action on an incident's timeline. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; id: string }> }
) {
  const { org, id } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    actionFormSchema,
    "action",
    (token, slug, input) => recordIncidentAction(token, slug, id, input),
    `/${encodeURIComponent(org)}/incidents/${encodeURIComponent(id)}`
  );
}
