import { NextResponse } from "next/server";
import type { z } from "zod";
import { handleAction } from "@/lib/action-route";
import type { ActionResult } from "@/lib/actions";
import { keptTextPage } from "@/lib/kept-text";
import { wantsJson } from "@/lib/request-guards";
import { WORK_CHANGES } from "@/lib/work/data";
import { isWorkStep, WORK_STEPS } from "@/lib/work/inputs";

export const dynamic = "force-dynamic";

/** One step on a work order. FastAPI checks the key of each step. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; org: string; step: string }> }
) {
  const { id, org, step } = await params;
  if (!isWorkStep(step)) return new NextResponse(null, { status: 404 });
  // The step picks the schema and the change together, so their types agree.
  const change = WORK_CHANGES[step] as (
    input: unknown
  ) => (token: string, slug: string, id: string) => Promise<ActionResult>;
  const back = `/${encodeURIComponent(org)}/work/${encodeURIComponent(id)}`;
  return handleAction(
    request,
    Promise.resolve({ org }),
    WORK_STEPS[step] as z.ZodType,
    `work-${step}`,
    (token, slug, input) => change(input)(token, slug, id),
    back,
    undefined,
    step === "note" && !wantsJson(request)
      ? keptTextPage(back, (name) => (name === "text" ? "Note" : undefined))
      : undefined
  );
}
