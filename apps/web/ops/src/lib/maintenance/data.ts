import "server-only";

import type { ClientInstance } from "@barrelsgd/api-client";
import {
  paginatedResponseWorkOrderAssetPublicSchema,
  paginatedResponseWorkOrderPublicSchema,
  paginatedResponseWorkOrderTemplatePublicSchema,
  workOrderAssetPublicSchema,
  workOrderMeSchema,
  workordersGetAsset,
  workordersGetMe,
  workordersGetSchedule,
  workordersListAssets,
  workordersListOrders,
  workordersListSchedules,
  workordersListTemplates,
} from "@barrelsgd/api-client";
import { cache } from "react";
import { OpsApiError, orgRequest, safeId } from "@/lib/api";
import { PAGE_SIZE } from "@/lib/guarding/words";
import {
  scheduleListSchema,
  scheduleReadSchema,
} from "@/lib/maintenance/schedule-state";
import { load } from "@/lib/org-calls";

export const workRights = cache(async (token: string, orgId: string) => {
  const me = await orgRequest(token, orgId, workOrderMeSchema, (client) =>
    workordersGetMe({ client }).unwrap()
  );
  return { ...me, has: (key: string) => me.can.includes(`workorders.${key}`) };
});

export async function requireWork(
  token: string,
  orgId: string,
  keys: string[]
) {
  const rights = await workRights(token, orgId);
  if (!keys.every(rights.has)) throw new OpsApiError(403);
  return rights.has;
}

type Operation = (client: ClientInstance) => Promise<unknown>;
export function maintenanceReader(token: string, orgId: string) {
  const read = <T>(schema: { parse: (raw: unknown) => T }, run: Operation) =>
    orgRequest(token, orgId, schema, run);
  return {
    asset: (id: string) =>
      read(workOrderAssetPublicSchema, (client) =>
        workordersGetAsset({ client, path: { asset_id: safeId(id) } }).unwrap()
      ),
    assets: (page: number, size = PAGE_SIZE, q?: string) =>
      read(paginatedResponseWorkOrderAssetPublicSchema, (client) =>
        workordersListAssets({ client, query: { page, size, q } }).unwrap()
      ),
    orders: (asset_id: string, page: number) =>
      read(paginatedResponseWorkOrderPublicSchema, (client) =>
        workordersListOrders({
          client,
          query: { asset_id, page, size: PAGE_SIZE },
        }).unwrap()
      ),
    schedule: (id: string) =>
      read(scheduleReadSchema, (client) =>
        workordersGetSchedule({
          client,
          path: { schedule_id: safeId(id) },
        }).unwrap()
      ),
    schedules: (
      page: number,
      filter: { asset_id?: string; active?: boolean } = {}
    ) =>
      read(scheduleListSchema, (client) =>
        workordersListSchedules({
          client,
          query: { ...filter, page, size: PAGE_SIZE },
        }).unwrap()
      ),
    templates: (page = 1) =>
      read(paginatedResponseWorkOrderTemplatePublicSchema, (client) =>
        workordersListTemplates({
          client,
          query: { page, size: 1000 },
        }).unwrap()
      ),
  };
}

export type WorkReader = ReturnType<typeof maintenanceReader>;
export function loadMaintenance<T>(
  token: string,
  org: string,
  keys: string[],
  read: (api: WorkReader, has: (key: string) => boolean) => Promise<T>
) {
  return load(token, org, async (id) =>
    read(maintenanceReader(token, id), await requireWork(token, id, keys))
  );
}
