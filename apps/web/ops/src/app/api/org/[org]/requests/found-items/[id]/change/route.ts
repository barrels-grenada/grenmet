import { handleAction } from "@/lib/action-route";
import { changeItem } from "@/lib/requests/found";
import { changeItemSchema } from "@/lib/requests/found-inputs";

export const dynamic = "force-dynamic";

/** Every step on one found item. FastAPI checks the key and the state of each. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; id: string }> }
) {
  const { org, id } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    changeItemSchema,
    "item-change",
    (token, slug, input) => changeItem(token, slug, id, input),
    `/${encodeURIComponent(org)}/requests/found-items/${encodeURIComponent(id)}`
  );
}
