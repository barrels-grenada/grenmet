import { handleAction } from "@/lib/action-route";
import { keptTextPage } from "@/lib/kept-text";
import { levelSchema } from "@/lib/passes/inputs";
import { saveLevel } from "@/lib/passes/steps";
import { oneBreak } from "@/lib/step-route";
import { typedField } from "@/lib/typed-fields";

export const dynamic = "force-dynamic";

/** Add or change an access level. FastAPI checks `passes.levels.save`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  const { org } = await params;
  const back = `/${encodeURIComponent(org)}/passes/settings`;
  return handleAction(
    request,
    Promise.resolve({ org }),
    oneBreak(levelSchema),
    "pass-level",
    saveLevel,
    back,
    undefined,
    keptTextPage(back, typedField)
  );
}
