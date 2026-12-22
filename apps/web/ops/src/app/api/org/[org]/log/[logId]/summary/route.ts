import { handleAction } from "@/lib/action-route";
import { saveFollowing } from "@/lib/following";
import { summaryFormSchema } from "@/lib/inputs";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; logId: string }> }
) {
  const { org, logId } = await params;
  return handleAction(
    request,
    params,
    summaryFormSchema,
    "subscribe",
    (token, slug, input) => saveFollowing(token, slug, { logId, ...input }),
    `/${encodeURIComponent(org)}/log/following?log=${encodeURIComponent(logId)}`
  );
}
