import { handleAction } from "@/lib/action-route";
import { takeBack } from "@/lib/handover";
import { acknowledgeFormSchema } from "@/lib/inputs";

export const dynamic = "force-dynamic";

/** Withdraw your own handover while nobody has acknowledged it. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; id: string }> }
) {
  const { org, id } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    acknowledgeFormSchema,
    "handover-withdraw",
    (token, slug) => takeBack(token, slug, id),
    `/${encodeURIComponent(org)}/log/handovers/${encodeURIComponent(id)}`
  );
}
