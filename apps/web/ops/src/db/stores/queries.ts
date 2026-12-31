import "server-only";

import type { RequisitionStatus } from "@barrelsgd/api-client";
import {
  storesGetAccess,
  storesGetAccessResponseSchema,
  storesGetRequisition,
  storesGetRequisitionResponseSchema,
  storesListItems,
  storesListItemsResponseSchema,
  storesListLocations,
  storesListLocationsResponseSchema,
  storesListRequisitions,
  storesListRequisitionsResponseSchema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { serviceClient } from "@/lib/server-session";

const refusedWith = (error: unknown, status: number) =>
  isAuthApiError(error) && error.status === status;

/** Active catalogue items (every page up to the API maximum). */
export async function getCatalogue(options: { activeOnly?: boolean } = {}) {
  const client = await serviceClient();
  const items = storesListItemsResponseSchema.parse(
    await storesListItems({
      client,
      query: { size: 1000, ...(options.activeOnly ? { active: true } : {}) },
    }).unwrap()
  );
  return items.data;
}

// Not used here, and an API from before this field does not send it: a page must
// still open while the two versions meet.
const accessSchema = storesGetAccessResponseSchema.omit({
  department_name: true,
});

/** Null when the user has no employment record or no stores permission. */
export async function getStoresAccessOrNull() {
  const client = await serviceClient();
  try {
    const access = accessSchema.parse(
      await storesGetAccess({ client }).unwrap()
    );
    return access.can_view ? access : null;
  } catch (error) {
    if (refusedWith(error, 403)) return null;
    throw error;
  }
}

export async function getLocations() {
  const client = await serviceClient();
  const locations = storesListLocationsResponseSchema.parse(
    await storesListLocations({ client }).unwrap()
  );
  return locations.data;
}

export async function getRequisitions(
  options: { statuses?: string[]; mine?: boolean } = {}
) {
  const client = await serviceClient();
  return storesListRequisitionsResponseSchema.parse(
    await storesListRequisitions({
      client,
      query: {
        size: 200,
        // The API refuses a word that is no status.
        ...(options.statuses
          ? { status: options.statuses as RequisitionStatus[] }
          : {}),
        ...(options.mine ? { mine: true } : {}),
      },
    }).unwrap()
  );
}

/** One requisition the caller can read, or null when it is not theirs to see. */
export async function getRequisition(id: string) {
  const client = await serviceClient();
  try {
    return storesGetRequisitionResponseSchema.parse(
      await storesGetRequisition({
        client,
        path: { requisition_id: id },
      }).unwrap()
    );
  } catch (error) {
    if (refusedWith(error, 404)) return null;
    throw error;
  }
}
