import { NextResponse } from "next/server";
import type { z } from "zod";
import { handleAction } from "@/lib/action-route";
import { keptTextPage } from "@/lib/safety/kept-text";
import { isStep, STEPS } from "@/lib/tickets/changes";
import { TICKET_UNSURE } from "@/lib/tickets/refusals";

export const dynamic = "force-dynamic";

/** One step of a ticket (`STEPS` lists them). FastAPI decides who may take it. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; step: string }> }
) {
  const { id, step } = await params;
  if (!isStep(step)) {
    return NextResponse.json({ error: "not-found" }, { status: 404 });
  }
  const back = `/tickets/${encodeURIComponent(id)}`;
  const { form, run, schema } = STEPS[step];
  return handleAction<z.ZodType>(
    request,
    Promise.resolve({ org: "" }),
    schema,
    form,
    (token, _org, input) => run(token, id, input as never),
    back,
    undefined,
    keptTextPage(back, TICKET_UNSURE)
  );
}
