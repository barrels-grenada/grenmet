import { handleAction } from "@/lib/action-route";
import { changeItem } from "@/lib/requests/found";
import { changeItemSchema, senderRequestId } from "@/lib/requests/found-inputs";

export const dynamic = "force-dynamic";

/** Every step on one found item. FastAPI checks the key and the state of each. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; id: string }> }
) {
  const { org, id } = await params;
  const origin = senderRequestId.safeParse(
    new URL(request.url).searchParams.get("request")
  ).data;
  const page = `/${encodeURIComponent(org)}/requests/found-items/${encodeURIComponent(id)}`;
  return handleAction(
    request,
    Promise.resolve({ org }),
    changeItemSchema,
    "item-change",
    (token, slug, input) =>
      changeItem(
        token,
        slug,
        id,
        origin && input.change === "hand_over"
          ? { ...input, origin_request_id: origin }
          : input
      ),
    origin ? `${page}?request=${origin}` : page
  );
}
