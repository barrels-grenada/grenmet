import { handleAction } from "@/lib/action-route";
import { startInspection } from "@/lib/inspections/data";
import { startInspectionSchema } from "@/lib/inspections/inputs";

export const dynamic = "force-dynamic";

/** Start an inspection. FastAPI checks `inspections.inspections.write`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  const { org } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    startInspectionSchema,
    "inspection-start",
    startInspection,
    `/${encodeURIComponent(org)}/inspections`
  );
}
