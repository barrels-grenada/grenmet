import { handleAction } from "@/lib/action-route";
import { logStartSchema, startLog } from "@/lib/log-start";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  const { org } = await params;
  return handleAction(
    request,
    params,
    logStartSchema,
    "log-start",
    startLog,
    `/${encodeURIComponent(org)}/log`,
    `${org}/log`
  );
}
