import { NextResponse } from "next/server";
import type { z } from "zod";
import { handleAction } from "@/lib/action-route";
import type { ActionResult } from "@/lib/actions";
import {
  blockVehicle,
  changeVehicle,
  orderWork,
  recordRepair,
  releaseVehicle,
  reportFault,
  retireVehicle,
  submitCheck,
} from "@/lib/fleet/data";
import {
  blockSchema,
  changeSchema,
  checkSchema,
  faultSchema,
  orderSchema,
  releaseSchema,
  repairSchema,
  retireSchema,
} from "@/lib/fleet/inputs";
import type { FLEET_SUBJECT } from "@/lib/fleet/pages";
import { fleetFormPage } from "@/lib/fleet/pages";

export const dynamic = "force-dynamic";

type Post = (
  request: Request,
  org: string,
  id: string,
  back: string
) => Promise<Response>;

const post =
  <S extends z.ZodType>(
    schema: S,
    form: keyof typeof FLEET_SUBJECT,
    run: (
      token: string,
      slug: string,
      id: string,
      input: z.output<S>
    ) => Promise<ActionResult>
  ): Post =>
  (request, org, id, back) =>
    handleAction(
      request,
      Promise.resolve({ org }),
      schema,
      form,
      (token, slug, input) => run(token, slug, id, input),
      back
    );

/** The steps on a vehicle. FastAPI checks the permission of each. */
const STEPS = new Map<string, Post>([
  ["block", post(blockSchema, "vehicle-block", blockVehicle)],
  ["check", post(checkSchema, "vehicle-check", submitCheck)],
  ["edit", post(changeSchema, "vehicle-edit", changeVehicle)],
  ["fault", post(faultSchema, "vehicle-fault", reportFault)],
  ["order", post(orderSchema, "vehicle-order", orderWork)],
  ["release", post(releaseSchema, "vehicle-release", releaseVehicle)],
  ["repair", post(repairSchema, "vehicle-repair", recordRepair)],
  ["retire", post(retireSchema, "vehicle-retire", retireVehicle)],
]);

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; org: string; step: string }> }
) {
  const { id, org, step } = await params;
  const run = STEPS.get(step);
  const back = fleetFormPage(
    encodeURIComponent(org),
    `vehicles/${encodeURIComponent(id)}/${step}`
  );
  if (!(run && back)) {
    return NextResponse.json({ error: "not-found" }, { status: 404 });
  }
  return run(request, org, id, back);
}
