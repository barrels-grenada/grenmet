import { handleAction } from "@/lib/action-route";
import { keptTextPage } from "@/lib/kept-text";
import { nothingSchema } from "@/lib/passes/inputs";
import { returnVisitor } from "@/lib/passes/steps";
import { oneBreak } from "@/lib/step-route";
import { typedField } from "@/lib/typed-fields";

export const dynamic = "force-dynamic";

/** A visitor pass is back. FastAPI checks `passes.visitors.return`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; org: string }> }
) {
  const { id, org } = await params;
  const back = `/${encodeURIComponent(org)}/passes/visitors`;
  return handleAction(
    request,
    Promise.resolve({ org }),
    oneBreak(nothingSchema),
    "visitor-return",
    (token, slug) => returnVisitor(token, slug, id),
    back,
    undefined,
    keptTextPage(back, typedField)
  );
}
