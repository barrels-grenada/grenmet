import { handleAction } from "@/lib/action-route";
import { changeRequest } from "@/lib/requests/change";
import { changeRequestSchema } from "@/lib/requests/inputs";

export const dynamic = "force-dynamic";

/** Every step on one request. FastAPI checks the key and the state of each. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; id: string }> }
) {
  const { org, id } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    changeRequestSchema,
    "request-change",
    (token, slug, input) => changeRequest(token, slug, id, input),
    `/${encodeURIComponent(org)}/requests/${encodeURIComponent(id)}`
  );
}
