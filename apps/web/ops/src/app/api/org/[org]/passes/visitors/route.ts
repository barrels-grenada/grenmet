import { handleAction } from "@/lib/action-route";
import { addVisitor } from "@/lib/passes/data";
import { visitorSchema } from "@/lib/passes/inputs";
import { passFormPage } from "@/lib/passes/pages";

export const dynamic = "force-dynamic";

/** Issue a visitor pass. FastAPI checks `passes.visitors.issue`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  const { org } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    visitorSchema,
    "visitor-new",
    addVisitor,
    passFormPage(encodeURIComponent(org), "passes/visitors") ?? undefined
  );
}
