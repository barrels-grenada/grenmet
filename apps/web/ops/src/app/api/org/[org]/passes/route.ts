import { handleAction } from "@/lib/action-route";
import { keptTextPage } from "@/lib/kept-text";
import { applySchema } from "@/lib/passes/inputs";
import { aboutQuery } from "@/lib/passes/pages";
import { apply } from "@/lib/passes/steps";
import { oneBreak } from "@/lib/step-route";
import { typedField } from "@/lib/typed-fields";

export const dynamic = "force-dynamic";

/** Apply for a pass. FastAPI checks `passes.applications.submit`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  const { org } = await params;
  const back = `/${encodeURIComponent(org)}/passes/apply`;
  return handleAction(
    request,
    Promise.resolve({ org }),
    oneBreak(applySchema),
    "pass-new",
    apply,
    back,
    undefined,
    keptTextPage((raw) => `${back}${aboutQuery(raw)}`, typedField)
  );
}
