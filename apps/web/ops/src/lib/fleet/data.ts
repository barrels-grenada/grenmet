import "server-only";

import {
  checkListSchema,
  fleetCheckList,
  fleetGetMe,
  fleetGetVehicle,
  fleetListChecks,
  fleetListDefects,
  fleetListKeys,
  fleetListVehicles,
  fleetMeSchema,
  fleetToday,
  fleetVehicleHistory,
  paginatedResponseCheckPublicSchema,
  paginatedResponseDefectPublicSchema,
  paginatedResponseKeyPublicSchema,
  paginatedResponseVehicleEventPublicSchema,
  paginatedResponseVehiclePublicSchema,
  vehiclePublicSchema,
} from "@barrelsgd/api-client";
import { cache } from "react";
import { orgRequest, safeId } from "@/lib/api";
import { load } from "@/lib/org-calls";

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

export function loadVehicle(
  token: string,
  slug: string,
  id: string,
  page: number
) {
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
              query: { open: true, page, size: FAULTS, vehicle_id: id },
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
      faults,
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
