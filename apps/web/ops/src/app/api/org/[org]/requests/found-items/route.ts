import { handleAction } from "@/lib/action-route";
import { addItem } from "@/lib/requests/found";
import { newItemSchema } from "@/lib/requests/found-inputs";
import { foundItemsReturnTo } from "@/lib/requests/pages";

export const dynamic = "force-dynamic";

/** Record a found item. FastAPI checks `requests.found_items.write`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  const { org } = await params;
  const page = `/${encodeURIComponent(org)}/requests/found-items`;
  const { searchParams } = new URL(request.url);
  return handleAction(
    request,
    params,
    newItemSchema,
    "item-new",
    addItem,
    foundItemsReturnTo(page, searchParams.get("request"))
  );
}
