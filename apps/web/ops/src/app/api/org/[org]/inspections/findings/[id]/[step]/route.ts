import { NextResponse } from "next/server";
import { handleAction } from "@/lib/action-route";
import {
  checkFinding,
  findingCheckSchema,
  isFindingStep,
} from "@/lib/inspections/findings";

export const dynamic = "force-dynamic";

/** What a check of a finding showed. FastAPI checks `inspections.findings.verify`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; org: string; step: string }> }
) {
  const { id, org, step } = await params;
  if (!isFindingStep(step)) return new NextResponse(null, { status: 404 });
  return handleAction(
    request,
    Promise.resolve({ org }),
    findingCheckSchema,
    `finding-${step}`,
    (token, slug, input) => checkFinding(step, input)(token, slug, id),
    `/${encodeURIComponent(org)}/inspections/findings`
  );
}
