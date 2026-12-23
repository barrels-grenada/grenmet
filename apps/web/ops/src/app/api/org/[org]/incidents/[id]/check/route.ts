import { handleAction } from "@/lib/action-route";
import { setIncidentCheck } from "@/lib/actions";
import { checkFormSchema } from "@/lib/inputs";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; id: string }> }
) {
  const { org, id } = await params;
  return handleAction(
    request,
    params,
    checkFormSchema,
    "check",
    (token, slug, input) => setIncidentCheck(token, slug, id, input),
    `/${encodeURIComponent(org)}/incidents/${encodeURIComponent(id)}`
  );
}
