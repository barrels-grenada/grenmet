import { handleAction } from "@/lib/action-route";
import { takeOver } from "@/lib/handover";
import { acknowledgeFormSchema } from "@/lib/inputs";

export const dynamic = "force-dynamic";

/** Acknowledge a handover. FastAPI records the name and time, once. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; id: string }> }
) {
  const { org, id } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    acknowledgeFormSchema,
    "close",
    (token, slug) => takeOver(token, slug, id),
    `/${encodeURIComponent(org)}/log/handovers/${encodeURIComponent(id)}`
  );
}
