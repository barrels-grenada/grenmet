import { handleAction } from "@/lib/action-route";
import { reopenIncidentById } from "@/lib/actions";
import { reopenFormSchema } from "@/lib/inputs";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; id: string }> }
) {
  const { org, id } = await params;
  return handleAction(
    request,
    params,
    reopenFormSchema,
    "reopen",
    (token, slug, input) => reopenIncidentById(token, slug, id, input),
    `/${encodeURIComponent(org)}/incidents/${encodeURIComponent(id)}`
  );
}
