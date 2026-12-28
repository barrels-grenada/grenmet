import { handleAction } from "@/lib/action-route";
import { addItem } from "@/lib/requests/found";
import { newItemSchema } from "@/lib/requests/found-inputs";
import { foundItemsReturnTo } from "@/lib/requests/pages";
import { keptTextPage } from "@/lib/safety/kept-text";

export const dynamic = "force-dynamic";

const LABELS = new Map([
  ["category", "Kind of item"],
  ["description", "Description"],
  ["found_on", "Day it was found"],
  ["place_found", "Where it was found"],
  ["storage_place", "Where it is kept"],
  ["airport", "Airport"],
]);

/** Record a found item. FastAPI checks `requests.found_items.write`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  const { org } = await params;
  const page = `/${encodeURIComponent(org)}/requests/found-items`;
  const { searchParams } = new URL(request.url);
  const back = foundItemsReturnTo(page, searchParams.get("request"));
  return handleAction(
    request,
    params,
    newItemSchema,
    "item-new",
    addItem,
    back,
    undefined,
    keptTextPage(back, (name) => LABELS.get(name))
  );
}
