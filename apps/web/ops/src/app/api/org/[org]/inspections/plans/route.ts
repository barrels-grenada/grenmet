import { handleAction } from "@/lib/action-route";
import { makePlan } from "@/lib/inspections/setup";
import { newPlanSchema } from "@/lib/inspections/setup-inputs";

export const dynamic = "force-dynamic";

/** Plan a round. FastAPI checks `inspections.plans.write`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  const { org } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    newPlanSchema,
    "plan-new",
    makePlan,
    `/${encodeURIComponent(org)}/inspections/plans`
  );
}
