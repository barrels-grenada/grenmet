import "server-only";

import {
  findingPageSchema,
  inspectionMeSchema,
  inspectionsGetMe,
  inspectionsListFindings,
  workOrderMeSchema,
  workordersGetMe,
} from "@barrelsgd/api-client";
import { orgRequest } from "@/lib/api";
import type { PlaceAsked } from "@/lib/inspections/finding-words";
import { load } from "@/lib/org-calls";

export const FINDINGS_ON_PAGE = 50;

/** Work orders are a product of their own: without them there is only no link. */
async function readsOrders(token: string, orgId: string) {
  try {
    const { can } = await orgRequest(
      token,
      orgId,
      workOrderMeSchema,
      (client) => workordersGetMe({ client }).unwrap()
    );
    return can.includes("workorders.orders.read");
  } catch {
    return false;
  }
}

/**
 * The findings that are not solved, the worst first and then the oldest. FastAPI
 * keeps the order. It leaves out and does not count findings about a person's work
 * for somebody without `inspections.persons.read`, so the page has to say that.
 */
export function loadFindings(
  token: string,
  slug: string,
  { page, place }: { page: number; place: PlaceAsked }
) {
  return load(token, slug, async (orgId) => {
    const query = {
      open_only: true,
      page,
      size: FINDINGS_ON_PAGE,
      ...(place.kind === "at" ? { location: place.name } : {}),
      ...(place.kind === "none" ? { no_location: true } : {}),
    };
    const [findings, { can }, orders] = await Promise.all([
      orgRequest(token, orgId, findingPageSchema, (client) =>
        inspectionsListFindings({ client, query }).unwrap()
      ),
      orgRequest(token, orgId, inspectionMeSchema, (client) =>
        inspectionsGetMe({ client }).unwrap()
      ),
      readsOrders(token, orgId),
    ]);
    const persons = can.includes("inspections.persons.read");
    return { ...findings, reads: { orders, persons } };
  });
}
