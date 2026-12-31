import { handleAction } from "@/lib/action-route";
import { changeActionSchema } from "@/lib/report-inputs";
import { changeAction } from "@/lib/reports";

export const dynamic = "force-dynamic";

/** Start, finish, reopen, drop or give an action. FastAPI checks the key of each step. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; id: string }> }
) {
  const { org, id } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    changeActionSchema,
    "action-change",
    (token, slug, input) => changeAction(token, slug, id, input),
    `/${encodeURIComponent(org)}/actions`
  );
}
