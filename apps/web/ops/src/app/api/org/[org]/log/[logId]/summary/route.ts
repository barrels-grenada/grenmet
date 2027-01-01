import { handleAction } from "@/lib/action-route";
import { setSummarySubscription, summaryFormSchema } from "@/lib/log-following";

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
    "log-summary",
    (token, slug, input) => setSummarySubscription(token, slug, logId, input),
    `/${encodeURIComponent(org)}/log/following?log=${encodeURIComponent(logId)}`
  );
}
