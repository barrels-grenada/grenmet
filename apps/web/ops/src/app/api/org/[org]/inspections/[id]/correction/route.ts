import { handleAction } from "@/lib/action-route";
import { addCorrection } from "@/lib/inspections/data";
import { correctionSchema } from "@/lib/inspections/inputs";

export const dynamic = "force-dynamic";

/** Correct a finished inspection. FastAPI checks `inspections.inspections.correct`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; org: string }> }
) {
  const { id, org } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    correctionSchema,
    "inspection-correction",
    (token, slug, input) => addCorrection(token, slug, id, input),
    `/${encodeURIComponent(org)}/inspections/${encodeURIComponent(id)}`
  );
}
