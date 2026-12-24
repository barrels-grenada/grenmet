import { handleAction } from "@/lib/action-route";
import { returnVisitor } from "@/lib/passes/data";
import { nothingSchema } from "@/lib/passes/inputs";
import { passFormPage } from "@/lib/passes/pages";

export const dynamic = "force-dynamic";

/** A visitor pass is back. FastAPI checks `passes.visitors.return`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; org: string }> }
) {
  const { id, org } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    nothingSchema,
    "visitor-return",
    (token, slug) => returnVisitor(token, slug, id),
    passFormPage(encodeURIComponent(org), "passes/visitors") ?? undefined
  );
}
