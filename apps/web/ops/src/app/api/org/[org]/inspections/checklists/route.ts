import { handleAction } from "@/lib/action-route";
import { makeChecklist } from "@/lib/inspections/setup";
import { newChecklistSchema } from "@/lib/inspections/setup-inputs";

export const dynamic = "force-dynamic";

/** Make a draft checklist. FastAPI checks `inspections.templates.write`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  const { org } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    newChecklistSchema,
    "checklist-new",
    makeChecklist,
    `/${encodeURIComponent(org)}/inspections/checklists`
  );
}
