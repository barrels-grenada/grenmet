import { NextResponse } from "next/server";
import type { z } from "zod";
import { handleAction } from "@/lib/action-route";
import type { ActionResult } from "@/lib/actions";
import { CHECKLIST_CHANGES } from "@/lib/inspections/setup";
import {
  CHECKLIST_STEPS,
  isChecklistStep,
} from "@/lib/inspections/setup-inputs";

export const dynamic = "force-dynamic";

/** One change to a checklist. FastAPI checks the key to write or to publish. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; org: string; step: string }> }
) {
  const { id, org, step } = await params;
  if (!isChecklistStep(step)) return new NextResponse(null, { status: 404 });
  // The step picks the schema and the change together, so their types agree.
  const change = CHECKLIST_CHANGES[step] as (
    input: unknown
  ) => (token: string, slug: string, id: string) => Promise<ActionResult>;
  return handleAction(
    request,
    Promise.resolve({ org }),
    CHECKLIST_STEPS[step] as z.ZodType,
    `checklist-${step}`,
    (token, slug, input) => change(input)(token, slug, id),
    `/${encodeURIComponent(org)}/inspections/checklists/${encodeURIComponent(id)}`
  );
}
