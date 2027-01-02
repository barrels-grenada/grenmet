import "server-only";

import type { ClientInstance } from "@barrelsgd/api-client";
import {
  paginatedResponseWorkOrderAssetPublicSchema,
  paginatedResponseWorkOrderPublicSchema,
  paginatedResponseWorkOrderSchedulePublicSchema,
  paginatedResponseWorkOrderTemplatePublicSchema,
  workOrderAssetPublicSchema,
  workOrderMeSchema,
  workordersGetAsset,
  workordersGetMe,
  workordersListAssets,
  workordersListOrders,
  workordersListSchedules,
  workordersListTemplates,
} from "@barrelsgd/api-client";
import { cache } from "react";
import { OpsApiError, orgRequest, safeId } from "@/lib/api";
import { PAGE_SIZE } from "@/lib/guarding/words";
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
const BATCH = 100;

async function all<T>(
  read: (
    page: number,
    size: number
  ) => Promise<{ data: T[]; total_pages: number }>
) {
  const first = await read(1, BATCH);
  const rows = first.data;
  for (let page = 2; page <= first.total_pages; page += 1) {
    rows.push(...(await read(page, BATCH)).data);
  }
  return rows;
}

function reader(token: string, orgId: string) {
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
    schedules: (page: number, size = PAGE_SIZE) =>
      read(paginatedResponseWorkOrderSchedulePublicSchema, (client) =>
        workordersListSchedules({ client, query: { page, size } }).unwrap()
      ),
    templates: () =>
      all((page, size) =>
        read(paginatedResponseWorkOrderTemplatePublicSchema, (client) =>
          workordersListTemplates({ client, query: { page, size } }).unwrap()
        )
      ),
  };
}

export type WorkReader = ReturnType<typeof reader>;
export function loadMaintenance<T>(
  token: string,
  org: string,
  keys: string[],
  read: (api: WorkReader, has: (key: string) => boolean) => Promise<T>
) {
  return load(token, org, async (id) =>
    read(reader(token, id), await requireWork(token, id, keys))
  );
}

export const allAssets = (api: WorkReader) => all(api.assets);
export const allSchedules = (api: WorkReader) => all(api.schedules);
