import { handleAction } from "@/lib/action-route";
import { handOver } from "@/lib/handover";
import { handoverFormSchema } from "@/lib/inputs";

export const dynamic = "force-dynamic";

/** Make a shift handover of one log. A refused post keeps what was typed. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; logId: string }> }
) {
  const { org, logId } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    handoverFormSchema,
    "entry",
    (token, slug, input) => handOver(token, slug, logId, input),
    `/${encodeURIComponent(org)}/log/handovers?log=${encodeURIComponent(logId)}`,
    logId
  );
}
