import { handleAction } from "@/lib/action-route";
import { addItem } from "@/lib/requests/found";
import { newItemSchema } from "@/lib/requests/found-inputs";

export const dynamic = "force-dynamic";

/** Record a found item. FastAPI checks `requests.found_items.write`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  const { org } = await params;
  return handleAction(
    request,
    params,
    newItemSchema,
    "item-new",
    addItem,
    `/${encodeURIComponent(org)}/requests/found-items`
  );
}
