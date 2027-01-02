import "server-only";

import type { BudgetCurrency, ClientInstance } from "@barrelsgd/api-client";
import {
  purchaseDetailSchema,
  purchasePageSchema,
  purchasePrintSchema,
  requisitionListPublicSchema,
  requisitionPublicSchema,
  storesGetPurchaseOrder,
  storesGetPurchaseSettings,
  storesGetPurchaseSettingsResponseSchema,
  storesGetRequisition,
  storesListPurchaseOrders,
  storesListPurchaseSigners,
  storesListPurchaseSignersResponseSchema,
  storesListRequisitions,
  storesPrintPurchaseOrder,
} from "@barrelsgd/api-client";
import { cache } from "react";
import { z } from "zod";
import { OpsApiError, orgRequest } from "@/lib/api";
import { budgetAccess } from "@/lib/budget/data";
import { PAGE_SIZE } from "@/lib/guarding/words";
import { maintenanceReader } from "@/lib/maintenance/data";
import { load } from "@/lib/org-calls";
import type { OrderQuery } from "./inputs";

export const orderId = (id: string) => {
  if (!z.uuid().safeParse(id).success) throw new OpsApiError(404);
  return { order_id: id };
};

export function purchaseReader(token: string, orgId: string) {
  const read = <T>(
    schema: { parse: (raw: unknown) => T },
    operation: (client: ClientInstance) => Promise<unknown>
  ) => orgRequest(token, orgId, schema, operation);
  const assets = maintenanceReader(token, orgId);
  return {
    read,
    list: (query: Partial<OrderQuery> = {}, size = PAGE_SIZE) =>
      read(purchasePageSchema, (client) =>
        storesListPurchaseOrders({
          client,
          query: { ...query, size },
        }).unwrap()
      ),
    order: (id: string) =>
      read(purchaseDetailSchema, (client) =>
        storesGetPurchaseOrder({ client, path: orderId(id) }).unwrap()
      ),
    print: (id: string) =>
      read(purchasePrintSchema, (client) =>
        storesPrintPurchaseOrder({ client, path: orderId(id) }).unwrap()
      ),
    levels: (currency: BudgetCurrency) =>
      read(storesGetPurchaseSettingsResponseSchema, (client) =>
        storesGetPurchaseSettings({ client, query: { currency } }).unwrap()
      ),
    signers: () =>
      read(storesListPurchaseSignersResponseSchema, (client) =>
        storesListPurchaseSigners({ client }).unwrap()
      ),
    requisition: async (id: string) => {
      const requisition = await read(requisitionPublicSchema, (client) =>
        storesGetRequisition({ client, path: { requisition_id: id } }).unwrap()
      );
      if (requisition.organisation_id !== orgId) throw new OpsApiError(404);
      return requisition;
    },
    requisitions: async (page: number) => {
      const { department_id } = await budgetAccess(token, orgId);
      const list = await read(requisitionListPublicSchema, (client) =>
        storesListRequisitions({
          client,
          query: { status: ["APPROVED"], department_id, page, size: PAGE_SIZE },
        }).unwrap()
      );
      return {
        ...list,
        data: list.data.filter(
          (req) =>
            req.organisation_id === orgId && req.department_id === department_id
        ),
      };
    },
    assets: assets.assets,
    asset: assets.asset,
  };
}
export type PurchaseReader = ReturnType<typeof purchaseReader>;
export const loadPurchase = <T>(
  token: string,
  org: string,
  read: (api: PurchaseReader) => Promise<T>
) => load(token, org, (orgId) => read(purchaseReader(token, orgId)));

export const purchaseAccess = cache(async (token: string, orgId: string) =>
  purchaseReader(token, orgId).list({}, 1)
);
