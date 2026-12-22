import { handleAction } from "@/lib/action-route";
import { changeFollowUp } from "@/lib/handover";
import { followUpFormSchema } from "@/lib/inputs";

export const dynamic = "force-dynamic";

/** Mark an entry as an open item, or close it. FastAPI checks `opslog.entries.write`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; id: string }> }
) {
  const { org, id } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    followUpFormSchema,
    "entry",
    (token, slug, input) => changeFollowUp(token, slug, id, input.change),
    `/${encodeURIComponent(org)}/log/entries/${encodeURIComponent(id)}`
  );
}
