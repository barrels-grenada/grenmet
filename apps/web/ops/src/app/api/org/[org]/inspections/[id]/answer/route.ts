import { handleAction } from "@/lib/action-route";
import { answerSchema } from "@/lib/inspections/answer";
import { recordAnswer } from "@/lib/inspections/data";

export const dynamic = "force-dynamic";

/** Save one answer. FastAPI checks `inspections.inspections.write`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; org: string }> }
) {
  const { id, org } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    answerSchema,
    "inspection-answer",
    (token, slug, input) => recordAnswer(token, slug, id, input),
    `/${encodeURIComponent(org)}/inspections/${encodeURIComponent(id)}`
  );
}
