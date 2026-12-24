import { handleAction } from "@/lib/action-route";
import { apply } from "@/lib/passes/data";
import { applySchema } from "@/lib/passes/inputs";
import { passFormPage } from "@/lib/passes/pages";

export const dynamic = "force-dynamic";

/** Apply for a pass. FastAPI checks `passes.applications.submit`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  const { org } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    applySchema,
    "pass-new",
    apply,
    passFormPage(encodeURIComponent(org), "passes") ?? undefined
  );
}
