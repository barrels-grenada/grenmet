import { handleAction } from "@/lib/action-route";
import { keptTextPage } from "@/lib/kept-text";
import { conditionsSchema } from "@/lib/passes/inputs";
import { publishConditions } from "@/lib/passes/steps";
import { oneBreak } from "@/lib/step-route";
import { typedField } from "@/lib/typed-fields";

export const dynamic = "force-dynamic";

/** Publish the conditions for a pass. FastAPI checks `passes.levels.save`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  const { org } = await params;
  const back = `/${encodeURIComponent(org)}/passes/settings`;
  return handleAction(
    request,
    Promise.resolve({ org }),
    oneBreak(conditionsSchema),
    "pass-conditions",
    publishConditions,
    back,
    undefined,
    keptTextPage(back, (name, form) =>
      name === "text" ? "Conditions" : typedField(name, form)
    )
  );
}
