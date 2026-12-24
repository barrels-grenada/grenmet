import { NextResponse } from "next/server";
import type { z } from "zod";
import { handleAction } from "@/lib/action-route";
import { changePlan } from "@/lib/inspections/setup";
import type { PlanChange } from "@/lib/inspections/setup-inputs";
import { isPlanStep, PLAN_STEPS } from "@/lib/inspections/setup-inputs";

export const dynamic = "force-dynamic";

/** Change, pause or resume a plan. FastAPI checks `inspections.plans.write`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; org: string; step: string }> }
) {
  const { id, org, step } = await params;
  if (!isPlanStep(step)) return new NextResponse(null, { status: 404 });
  return handleAction(
    request,
    Promise.resolve({ org }),
    PLAN_STEPS[step] as z.ZodType<PlanChange>,
    `plan-${step}`,
    (token, slug, input) => changePlan(step, input)(token, slug, id),
    `/${encodeURIComponent(org)}/inspections/plans`
  );
}
