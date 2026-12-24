import { handleAction } from "@/lib/action-route";
import { publishConditions } from "@/lib/passes/data";
import { conditionsSchema } from "@/lib/passes/inputs";
import { passFormPage } from "@/lib/passes/pages";

export const dynamic = "force-dynamic";

/** Publish the conditions for a pass. FastAPI checks `passes.levels.save`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  const { org } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    conditionsSchema,
    "pass-conditions",
    publishConditions,
    passFormPage(encodeURIComponent(org), "passes/conditions") ?? undefined
  );
}
