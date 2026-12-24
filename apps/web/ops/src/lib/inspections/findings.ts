import "server-only";

import {
  findingPageSchema,
  findingPublicSchema,
  inspectionMeSchema,
  inspectionsGetMe,
  inspectionsListFindings,
  inspectionsOrderWork,
  workOrderMeSchema,
  workordersGetMe,
} from "@barrelsgd/api-client";
import { z } from "zod";
import type { ActionResult } from "@/lib/actions";
import { OpsApiError, orgRequest, safeId } from "@/lib/api";
import type { PlaceAsked } from "@/lib/inspections/finding-words";
import { INSPECTION_SUBJECT } from "@/lib/inspections/pages";
import { load, write } from "@/lib/org-calls";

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
    const may = { order: can.includes("inspections.findings.order") };
    return { ...findings, may, reads: { orders, persons } };
  });
}

/** The part of the list that was shown, so that the same part comes back. */
export const findingOrderSchema = z.object({
  page: z.coerce.number().int().min(1).max(9999).catch(1),
  place: z.string().max(203).catch(""),
});

export const ORDER_CONFLICT =
  "No work order was asked for. The finding was solved or accepted meanwhile, or work orders are not switched on for this organisation. Look at the list as it is now.";

/** Asking twice makes one order: FastAPI sends nothing the second time. */
export function askForWork(
  token: string,
  slug: string,
  id: string,
  { page, place }: z.output<typeof findingOrderSchema>
): Promise<ActionResult> {
  return write(token, slug, ORDER_CONFLICT, async (orgId) => {
    const path = { finding_id: safeId(id) };
    try {
      const { status } = await orgRequest(
        token,
        orgId,
        findingPublicSchema,
        (client) => inspectionsOrderWork({ client, path }).unwrap()
      );
      // Without work orders FastAPI answers well and leaves the finding open.
      if (status !== "work_ordered") {
        return { kind: "conflict", message: ORDER_CONFLICT };
      }
    } catch (error) {
      if (error instanceof OpsApiError && error.status === 409) {
        return { kind: "conflict", message: ORDER_CONFLICT };
      }
      throw error;
    }
    const shown = new URLSearchParams({ page: String(page), place });
    return {
      kind: "ok",
      message: INSPECTION_SUBJECT["finding-order"],
      to: `/${encodeURIComponent(slug)}/inspections/findings?${shown}`,
    };
  });
}
