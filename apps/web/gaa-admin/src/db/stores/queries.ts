import "server-only";

import {
  storesGetAccessResponseSchema,
  storesGetRequisitionResponseSchema,
  storesListItemsResponseSchema,
  storesListLocationsResponseSchema,
  storesListRequisitionsResponseSchema,
} from "@barrelsgd/api-client";
import type { z } from "zod";
import { StoresAccessError } from "@/db/stores/stores-access-error";
import { StoresNotFoundError } from "@/db/stores/stores-not-found-error";
import { getAuthApiBaseUrl, getAuthApiPrefix } from "@/lib/auth-config";
import {
  exchangeSessionForAccessToken,
  readSessionCookie,
} from "@/lib/server-session";

export type {
  ItemPublic,
  LocationPublic,
  RequisitionLinePublic,
  RequisitionPublic,
  RequisitionStatus,
  StoresAccessPublic,
} from "@barrelsgd/api-client";

async function storesGet<T extends z.ZodType>(
  path: string,
  schema: T
): Promise<z.infer<T>> {
  const secret = await readSessionCookie();
  if (!secret) throw new Error("Sign in to use the stores");
  const { access_token } = await exchangeSessionForAccessToken(secret);
  const response = await fetch(
    new URL(`${getAuthApiPrefix()}/stores${path}`, getAuthApiBaseUrl()),
    {
      headers: {
        Authorization: `Bearer ${access_token}`,
      },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    }
  );
  if (response.status === 403) throw new StoresAccessError();
  if (response.status === 404) throw new StoresNotFoundError();
  if (!response.ok) throw new Error("Stores data unavailable");
  return schema.parse(await response.json());
}

// Not used here, and an API from before this field does not send it: a page must
// still open while the two versions meet.
const accessSchema = storesGetAccessResponseSchema.omit({
  department_name: true,
});

export function getStoresAccess() {
  return storesGet("/access", accessSchema);
}

/** Active catalogue items (every page up to the API maximum). */
export async function getCatalogue(options: { activeOnly?: boolean } = {}) {
  const query = new URLSearchParams({ size: "1000" });
  if (options.activeOnly) query.set("active", "true");
  const result = await storesGet(
    `/items?${query}`,
    storesListItemsResponseSchema
  );
  return result.data;
}

/** Null when the user has no employment record or no stores permission. */
export async function getStoresAccessOrNull() {
  try {
    const access = await getStoresAccess();
    return access.can_view ? access : null;
  } catch (error) {
    if (error instanceof StoresAccessError) return null;
    throw error;
  }
}

export async function getLocations() {
  const result = await storesGet(
    "/locations",
    storesListLocationsResponseSchema
  );
  return result.data;
}

export async function getRequisitions(
  options: { statuses?: string[]; mine?: boolean } = {}
) {
  const query = new URLSearchParams({ size: "200" });
  for (const status of options.statuses ?? []) query.append("status", status);
  if (options.mine) query.set("mine", "true");
  const result = await storesGet(
    `/requisitions?${query}`,
    storesListRequisitionsResponseSchema
  );
  return result;
}

/** One requisition the caller can read, or null when it is not theirs to see. */
export async function getRequisition(id: string) {
  try {
    return await storesGet(
      `/requisitions/${encodeURIComponent(id)}`,
      storesGetRequisitionResponseSchema
    );
  } catch (error) {
    if (error instanceof StoresNotFoundError) return null;
    throw error;
  }
}
