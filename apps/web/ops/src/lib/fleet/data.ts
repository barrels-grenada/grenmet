import "server-only";

import {
  checkListSchema,
  checkPublicSchema,
  defectPublicSchema,
  defectReportPublicSchema,
  fleetBlockVehicle,
  fleetCheckList,
  fleetCreateVehicle,
  fleetGetMe,
  fleetGetVehicle,
  fleetListChecks,
  fleetListDefects,
  fleetListKeys,
  fleetListVehicles,
  fleetMeSchema,
  fleetReleaseVehicle,
  fleetRepairDefect,
  fleetReportDefect,
  fleetRequestOrder,
  fleetRetireVehicle,
  fleetSubmitCheck,
  fleetToday,
  fleetUpdateVehicle,
  fleetVehicleHistory,
  paginatedResponseCheckPublicSchema,
  paginatedResponseDefectPublicSchema,
  paginatedResponseKeyPublicSchema,
  paginatedResponseVehicleEventPublicSchema,
  paginatedResponseVehiclePublicSchema,
  vehicleEventPublicSchema,
  vehiclePublicSchema,
} from "@barrelsgd/api-client";
import { cache } from "react";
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
import { load, write } from "@/lib/org-calls";

/** What a 409 means when the API gave no words; also for scripts-off notices. */
export const VEHICLE_CONFLICT =
  "This vehicle changed since you opened it, or that step is not possible now. Look at it as it is.";

/** The most vehicles on one page; the page says when there are more. */
const VEHICLES = 200;
const CHECKS = 10;
const EVENTS = 20;
const KEYS = 20;
const FAULTS = 100;
/** The most FastAPI gives at once. */
export const ALL = 1000;

/** The fleet permissions this person holds now; FastAPI decides again on each step. */
export const rightsOf = cache(async (token: string, orgId: string) => {
  const me = await orgRequest(token, orgId, fleetMeSchema, (client) =>
    fleetGetMe({ client }).unwrap()
  );
  return new Set(me.can);
});

/** All vehicles in use, or with words those whose number, name or plate has them. */
export function loadVehicles(token: string, slug: string, q: string) {
  return load(token, slug, async (orgId) => {
    const [can, page] = await Promise.all([
      rightsOf(token, orgId),
      orgRequest(
        token,
        orgId,
        paginatedResponseVehiclePublicSchema,
        (client) =>
          q
            ? fleetListVehicles({
                client,
                query: { q, size: VEHICLES },
              }).unwrap()
            : fleetToday({ client, query: { size: VEHICLES } }).unwrap()
      ),
    ]);
    return { can, count: page.count, vehicles: page.data };
  });
}

/** What both pages of one vehicle show: the vehicle, its points and last checks. */
async function readVehicle(token: string, orgId: string, id: string) {
  const path = { vehicle_id: safeId(id) };
  const [can, vehicle, list, checks] = await Promise.all([
    rightsOf(token, orgId),
    orgRequest(token, orgId, vehiclePublicSchema, (client) =>
      fleetGetVehicle({ client, path }).unwrap()
    ),
    orgRequest(token, orgId, checkListSchema, (client) =>
      fleetCheckList({ client, path }).unwrap()
    ),
    orgRequest(token, orgId, paginatedResponseCheckPublicSchema, (client) =>
      fleetListChecks({ client, path, query: { size: CHECKS } }).unwrap()
    ),
  ]);
  return { can, checks: checks.data, list, vehicle };
}

export function loadCheckForm(token: string, slug: string, id: string) {
  return load(token, slug, (orgId) => readVehicle(token, orgId, id));
}

export function loadVehicle(token: string, slug: string, id: string) {
  return load(token, slug, async (orgId) => {
    const path = { vehicle_id: safeId(id) };
    const [read, events] = await Promise.all([
      readVehicle(token, orgId, id),
      orgRequest(
        token,
        orgId,
        paginatedResponseVehicleEventPublicSchema,
        (client) =>
          fleetVehicleHistory({
            client,
            path,
            query: { size: EVENTS },
          }).unwrap()
      ),
    ]);
    // Null for a person who may not read faults: the page then claims nothing.
    const faults = read.can.has("fleet.defects.read")
      ? await orgRequest(
          token,
          orgId,
          paginatedResponseDefectPublicSchema,
          (client) =>
            fleetListDefects({
              client,
              query: { open: true, size: FAULTS, vehicle_id: id },
            }).unwrap()
        )
      : null;
    const keys = read.can.has("fleet.keys.read")
      ? await orgRequest(
          token,
          orgId,
          paginatedResponseKeyPublicSchema,
          (client) =>
            fleetListKeys({
              client,
              query: { size: KEYS, vehicle_id: id },
            }).unwrap()
        )
      : null;
    return {
      ...read,
      events: events.data,
      faults: faults?.data ?? null,
      keys: keys?.data ?? null,
    };
  });
}

/** The open faults of all vehicles, with the vehicle each belongs to. */
export function loadFaults(token: string, slug: string) {
  return load(token, slug, async (orgId) => {
    const [can, faults, vehicles] = await Promise.all([
      rightsOf(token, orgId),
      orgRequest(token, orgId, paginatedResponseDefectPublicSchema, (client) =>
        fleetListDefects({
          client,
          query: { open: true, size: FAULTS },
        }).unwrap()
      ),
      orgRequest(token, orgId, paginatedResponseVehiclePublicSchema, (client) =>
        fleetListVehicles({ client, query: { size: ALL } }).unwrap()
      ),
    ]);
    return {
      can,
      count: faults.count,
      faults: faults.data,
      vehicles: new Map(vehicles.data.map((v) => [v.id, v])),
    };
  });
}

/** For the form of a vehicle: the places in use, and the vehicle to change. */
export function loadVehicleForm(token: string, slug: string, id?: string) {
  return load(token, slug, async (orgId) => {
    const [can, vehicles, vehicle] = await Promise.all([
      rightsOf(token, orgId),
      orgRequest(token, orgId, paginatedResponseVehiclePublicSchema, (client) =>
        fleetListVehicles({ client, query: { size: ALL } }).unwrap()
      ),
      id
        ? orgRequest(token, orgId, vehiclePublicSchema, (client) =>
            fleetGetVehicle({
              client,
              path: { vehicle_id: safeId(id) },
            }).unwrap()
          )
        : null,
    ]);
    const places = vehicles.data.map((v) => v.home_place);
    return { can, places: [...new Set(places)].sort(), vehicle };
  });
}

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
