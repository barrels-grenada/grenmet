import { handleAction } from "@/lib/action-route";
import { addIncidentNote } from "@/lib/actions";
import { noteFormSchema } from "@/lib/inputs";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; id: string }> }
) {
  const { org, id } = await params;
  return handleAction(
    request,
    params,
    noteFormSchema,
    "note",
    (token, slug, input) => addIncidentNote(token, slug, id, input),
    `/${encodeURIComponent(org)}/incidents/${encodeURIComponent(id)}`
  );
}
