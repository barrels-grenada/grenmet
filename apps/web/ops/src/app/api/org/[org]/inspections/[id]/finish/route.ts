import { handleAction } from "@/lib/action-route";
import { finishInspection } from "@/lib/inspections/data";
import { finishInspectionSchema } from "@/lib/inspections/inputs";

export const dynamic = "force-dynamic";

/** Sign and finish. FastAPI checks `inspections.inspections.finish`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; org: string }> }
) {
  const { id, org } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    finishInspectionSchema,
    "inspection-finish",
    (token, slug, input) => finishInspection(token, slug, id, input),
    `/${encodeURIComponent(org)}/inspections/${encodeURIComponent(id)}/finish`
  );
}
