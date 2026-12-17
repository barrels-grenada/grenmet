import { handleAction } from "@/lib/action-route";
import { addLogComment } from "@/lib/actions";
import { commentFormSchema } from "@/lib/inputs";

export const dynamic = "force-dynamic";

/** Add an update to an ops log entry. FastAPI checks `opslog.entries.write` and the log lock. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; id: string }> }
) {
  const { org, id } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    commentFormSchema,
    "comment",
    (token, slug, input) => addLogComment(token, slug, id, input),
    `/${encodeURIComponent(org)}/log/entries/${encodeURIComponent(id)}`
  );
}
