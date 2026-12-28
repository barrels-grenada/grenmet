import { handleAction } from "@/lib/action-route";
import { changeRequest } from "@/lib/requests/change";
import { changeRequestSchema } from "@/lib/requests/inputs";
import { keptTextPage } from "@/lib/safety/kept-text";

export const dynamic = "force-dynamic";

/** Every step on one request. FastAPI checks the key and the state of each. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; id: string }> }
) {
  const { org, id } = await params;
  const page = `/${encodeURIComponent(org)}/requests/${encodeURIComponent(id)}`;
  const keepNote = keptTextPage(page, (name) =>
    name === "text" ? "Note" : undefined
  );
  return handleAction(
    request,
    Promise.resolve({ org }),
    changeRequestSchema,
    "request-change",
    (token, slug, input) => changeRequest(token, slug, id, input),
    page,
    undefined,
    (refusal) => {
      const raw = refusal.raw as { change?: unknown } | null;
      return raw?.change === "note" ? keepNote(refusal) : undefined;
    }
  );
}
