import "server-only";

import {
  checkPublicSchema,
  defectPublicSchema,
  defectReportPublicSchema,
  fleetBlockVehicle,
  fleetCreateVehicle,
  fleetReleaseVehicle,
  fleetRepairDefect,
  fleetReportDefect,
  fleetRequestOrder,
  fleetRetireVehicle,
  fleetSubmitCheck,
  fleetUpdateVehicle,
  vehicleEventPublicSchema,
  vehiclePublicSchema,
} from "@barrelsgd/api-client";
import type { z } from "zod";
import type { ActionResult } from "@/lib/actions";
import { OpsApiError, orgRequest, safeId } from "@/lib/api";
import type {
  blockSchema,
  changeSchema,
  checkSchema,
  faultSchema,
  newVehicleSchema,
  orderSchema,
  releaseSchema,
  repairSchema,
  retireSchema,
} from "@/lib/fleet/inputs";
import { FLEET_SUBJECT } from "@/lib/fleet/pages";
import { SAVED_ALREADY } from "@/lib/once";
import { write } from "@/lib/org-calls";

/** What a 409 means when the API gave no words */
const VEHICLE_CONFLICT =
  "This vehicle changed since you opened it, or that step is not possible now. Look at it as it is.";

/** FastAPI's words when one key comes with other content (`fleet/service.py`). */
export const KEY_USED = "This step was sent before";

/** The key and the time every step carries. The time is that of the press. */
export const phone = (request: string) => ({
  client_key: request,
  client_time: new Date().toISOString(),
});

/** One step on one vehicle; afterwards the vehicle's own page opens. */
function step(
  token: string,
  slug: string,
  id: string,
  form: keyof typeof FLEET_SUBJECT,
  send: (orgId: string, path: { vehicle_id: string }) => Promise<unknown>
): Promise<ActionResult> {
  return write(token, slug, VEHICLE_CONFLICT, async (orgId) => {
    try {
      await send(orgId, { vehicle_id: safeId(id) });
    } catch (error) {
      // The first try is saved in full, and this one has a later time.
      if (error instanceof OpsApiError && error.detail?.startsWith(KEY_USED)) {
        return { kind: "conflict", message: SAVED_ALREADY };
      }
      throw error;
    }
    return {
      kind: "ok",
      message: FLEET_SUBJECT[form],
      to: `/${encodeURIComponent(slug)}/vehicles/${encodeURIComponent(id)}`,
    };
  });
}

export function submitCheck(
  token: string,
  slug: string,
  id: string,
  { request, ...input }: z.output<typeof checkSchema>
) {
  const body = { ...input, ...phone(request) };
  return step(token, slug, id, "vehicle-check", (orgId, path) =>
    orgRequest(token, orgId, checkPublicSchema, (client) =>
      fleetSubmitCheck({ body, client, path }).unwrap()
    )
  );
}

export function blockVehicle(
  token: string,
  slug: string,
  id: string,
  { reason, request }: z.output<typeof blockSchema>
) {
  const body = { reason, ...phone(request) };
  return step(token, slug, id, "vehicle-block", (orgId, path) =>
    orgRequest(token, orgId, vehicleEventPublicSchema, (client) =>
      fleetBlockVehicle({ body, client, path }).unwrap()
    )
  );
}

export function releaseVehicle(
  token: string,
  slug: string,
  id: string,
  { block_id, request }: z.output<typeof releaseSchema>
) {
  const body = { block_id, ...phone(request) };
  return step(token, slug, id, "vehicle-release", (orgId, path) =>
    orgRequest(token, orgId, vehicleEventPublicSchema, (client) =>
      fleetReleaseVehicle({ body, client, path }).unwrap()
    )
  );
}

export function reportFault(
  token: string,
  slug: string,
  id: string,
  { note, request, safety }: z.output<typeof faultSchema>
) {
  const body = { note, safety, ...phone(request) };
  return step(token, slug, id, "vehicle-fault", (orgId, path) =>
    orgRequest(token, orgId, defectReportPublicSchema, (client) =>
      fleetReportDefect({ body, client, path }).unwrap()
    )
  );
}

export function changeVehicle(
  token: string,
  slug: string,
  id: string,
  { changes, seen }: z.output<typeof changeSchema>
) {
  return step(token, slug, id, "vehicle-edit", (orgId, path) =>
    orgRequest(token, orgId, vehiclePublicSchema, (client) =>
      fleetUpdateVehicle({
        body: { ...changes, seen },
        client,
        path,
      }).unwrap()
    )
  );
}

export function retireVehicle(
  token: string,
  slug: string,
  id: string,
  body: z.output<typeof retireSchema>
) {
  return step(token, slug, id, "vehicle-retire", (orgId, path) =>
    orgRequest(token, orgId, vehicleEventPublicSchema, (client) =>
      fleetRetireVehicle({ body, client, path }).unwrap()
    )
  );
}

export function recordRepair(
  token: string,
  slug: string,
  id: string,
  { fault, note }: z.output<typeof repairSchema>
) {
  const path = { defect_id: safeId(fault) };
  return step(token, slug, id, "vehicle-repair", (orgId) =>
    orgRequest(token, orgId, defectPublicSchema, (client) =>
      fleetRepairDefect({ body: { note }, client, path }).unwrap()
    )
  );
}

export function orderWork(
  token: string,
  slug: string,
  id: string,
  { fault }: z.output<typeof orderSchema>
) {
  const path = { defect_id: safeId(fault) };
  return step(token, slug, id, "vehicle-order", (orgId) =>
    orgRequest(token, orgId, defectPublicSchema, (client) =>
      fleetRequestOrder({ client, path }).unwrap()
    )
  );
}

export function addVehicle(
  token: string,
  slug: string,
  body: z.output<typeof newVehicleSchema>
) {
  return write(token, slug, VEHICLE_CONFLICT, async (orgId) => {
    // The number is taken once: a second send makes no second vehicle.
    const { id } = await orgRequest(
      token,
      orgId,
      vehiclePublicSchema,
      (client) => fleetCreateVehicle({ body, client }).unwrap()
    );
    return {
      kind: "ok",
      message: FLEET_SUBJECT["vehicle-new"],
      to: `/${encodeURIComponent(slug)}/vehicles/${encodeURIComponent(id)}`,
    };
  });
}
