import { handleAction } from "@/lib/action-route";
import { keptTextPage } from "@/lib/kept-text";
import { returnVisitor } from "@/lib/passes/data";
import { nothingSchema } from "@/lib/passes/inputs";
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
    nothingSchema,
    "visitor-return",
    (token, slug) => returnVisitor(token, slug, id),
    back,
    undefined,
    keptTextPage(back, typedField)
  );
}
