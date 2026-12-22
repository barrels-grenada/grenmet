import { handleAction } from "@/lib/action-route";
import { startLog } from "@/lib/actions";
import { logFormSchema } from "@/lib/inputs";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  const { org } = await params;
  return handleAction(
    request,
    params,
    logFormSchema,
    "log",
    startLog,
    `/${encodeURIComponent(org)}/log?start=1`
  );
}
