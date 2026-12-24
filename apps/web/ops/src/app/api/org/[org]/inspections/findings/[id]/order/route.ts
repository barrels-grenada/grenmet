import { handleAction } from "@/lib/action-route";
import { askForWork, findingOrderSchema } from "@/lib/inspections/findings";

export const dynamic = "force-dynamic";

/** Ask for the work order of a finding. FastAPI checks `inspections.findings.order`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; org: string }> }
) {
  const { id, org } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    findingOrderSchema,
    "finding-order",
    (token, slug, shown) => askForWork(token, slug, id, shown),
    `/${encodeURIComponent(org)}/inspections/findings`
  );
}
