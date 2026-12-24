import { handleAction } from "@/lib/action-route";
import { saveLevel } from "@/lib/passes/data";
import { levelSchema } from "@/lib/passes/inputs";
import { passFormPage } from "@/lib/passes/pages";

export const dynamic = "force-dynamic";

/** Add or change an access level. FastAPI checks `passes.levels.save`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  const { org } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    levelSchema,
    "pass-level",
    saveLevel,
    passFormPage(encodeURIComponent(org), "passes/levels") ?? undefined
  );
}
