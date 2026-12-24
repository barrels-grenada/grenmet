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
import { fleetFormPage } from "@/lib/fleet/pages";
import {
  blockVehicle,
  changeVehicle,
  orderWork,
  recordRepair,
  releaseVehicle,
  reportFault,
  retireVehicle,
  submitCheck,
} from "@/lib/fleet/steps";
import { post, stepRoute } from "@/lib/step-route";

export const dynamic = "force-dynamic";

/** The steps on a vehicle. FastAPI checks the permission of each. */
const STEPS = new Map([
  ["block", post(blockSchema, "vehicle-block", blockVehicle)],
  ["check", post(checkSchema, "vehicle-check", submitCheck)],
  ["edit", post(changeSchema, "vehicle-edit", changeVehicle)],
  ["fault", post(faultSchema, "vehicle-fault", reportFault)],
  ["order", post(orderSchema, "vehicle-order", orderWork)],
  ["release", post(releaseSchema, "vehicle-release", releaseVehicle)],
  ["repair", post(repairSchema, "vehicle-repair", recordRepair)],
  ["retire", post(retireSchema, "vehicle-retire", retireVehicle)],
]);

export const POST = stepRoute("vehicles", STEPS, fleetFormPage);
