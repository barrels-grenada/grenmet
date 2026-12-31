import "server-only";

import {
  inspectionMeSchema,
  inspectionsGetMe,
  workOrderMeSchema,
  workordersGetMe,
} from "@barrelsgd/api-client";
import { cache } from "react";
import { membershipFor } from "@/lib/actions";
import { orgRequest } from "@/lib/api";
import { budgetAccess } from "@/lib/budget/data";
import { rightsOf } from "@/lib/fleet/data";
import { guardingMe } from "@/lib/guarding/data";
import { passMe } from "@/lib/passes/data";
import { getSession } from "@/lib/session";
import { tenancyMe } from "@/lib/tenancies/data";

/** The parts of Ops for work outside that this person may read. */
export interface FieldMenu {
  budget: boolean;
  inspections: boolean;
  /** Everybody can hold a key, so this follows the product, not a role. */
  keys: boolean;
  passes: boolean;
  security: boolean;
  tenancies: boolean;
  vehicles: boolean;
  work: boolean;
}

export const NO_FIELD_WORK: FieldMenu = {
  budget: false,
  inspections: false,
  keys: false,
  passes: false,
  security: false,
  tenancies: false,
  vehicles: false,
  work: false,
};

/** The rights in one product, or null when it is off or does not answer. */
async function held(
  asked: Promise<ReadonlySet<string>>
): Promise<ReadonlySet<string> | null> {
  try {
    return await asked;
  } catch {
    return null;
  }
}

const rights = async (asked: Promise<{ can: string[] }>) =>
  new Set((await asked).can);

/** What to show in the menu. No answer means no menu item, never an error. */
export const fieldMenu = cache(async (slug: string): Promise<FieldMenu> => {
  try {
    const session = await getSession();
    if (!session) return NO_FIELD_WORK;
    const { accessToken } = session;
    const membership = await membershipFor(accessToken, slug);
    if (!membership) return NO_FIELD_WORK;
    const { id } = membership.organisation;
    // Each product answers for itself: one that is off hides only its own items.
    const [inspections, work, fleet, passes, tenancies, security, budget] =
      await Promise.all([
        held(
          rights(
            orgRequest(accessToken, id, inspectionMeSchema, (client) =>
              inspectionsGetMe({ client }).unwrap()
            )
          )
        ),
        held(
          rights(
            orgRequest(accessToken, id, workOrderMeSchema, (client) =>
              workordersGetMe({ client }).unwrap()
            )
          )
        ),
        held(rightsOf(accessToken, id)),
        held(rights(passMe(accessToken, id))),
        held(rights(tenancyMe(accessToken, id))),
        held(rights(guardingMe(accessToken, id))),
        budgetAccess(accessToken, id)
          .then(
            (access) =>
              access.can_read_budget_requests || access.can_manage_budget_deputy
          )
          .catch(() => false),
      ]);
    return {
      budget,
      inspections: inspections?.has("inspections.inspections.read") ?? false,
      keys: fleet !== null,
      passes: (passes?.size ?? 0) > 0,
      security: security?.has("guarding.board.read") ?? false,
      tenancies: (tenancies?.size ?? 0) > 0,
      vehicles: fleet?.has("fleet.vehicles.read") ?? false,
      work: work?.has("workorders.orders.read") ?? false,
    };
  } catch {
    return NO_FIELD_WORK;
  }
});

/** Longer than an answer takes: a slow one costs menu items, not the page. */
const PATIENCE_MS = 1500;

export async function fieldMenuSoon(slug: string): Promise<FieldMenu> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<FieldMenu>((resolve) => {
    timer = setTimeout(() => resolve(NO_FIELD_WORK), PATIENCE_MS);
  });
  try {
    return await Promise.race([fieldMenu(slug), late]);
  } finally {
    clearTimeout(timer);
  }
}
