import { handleAction } from "@/lib/action-route";
import { keptTextPage } from "@/lib/kept-text";
import { visitorSchema } from "@/lib/passes/inputs";
import { addVisitor } from "@/lib/passes/steps";
import { oneBreak } from "@/lib/step-route";
import { typedField } from "@/lib/typed-fields";

export const dynamic = "force-dynamic";

/** Issue a visitor pass. FastAPI checks `passes.visitors.issue`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  const { org } = await params;
  const back = `/${encodeURIComponent(org)}/passes/visitors`;
  return handleAction(
    request,
    Promise.resolve({ org }),
    oneBreak(visitorSchema),
    "visitor-new",
    addVisitor,
    back,
    undefined,
    keptTextPage(back, typedField)
  );
}
