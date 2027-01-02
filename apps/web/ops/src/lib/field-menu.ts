import "server-only";

import { inspectionMeSchema, inspectionsGetMe } from "@barrelsgd/api-client";
import { cache } from "react";
import { membershipFor } from "@/lib/actions";
import { orgRequest } from "@/lib/api";
import { budgetAccess } from "@/lib/budget/data";
import { budgetOn } from "@/lib/budget/switch";
import { rightsOf } from "@/lib/fleet/data";
import { guardingMe } from "@/lib/guarding/data";
import { workRights } from "@/lib/maintenance/data";
import { passMe } from "@/lib/passes/data";
import { purchaseAccess } from "@/lib/purchase/data";
import { getSession } from "@/lib/session";
import { tenancyMe } from "@/lib/tenancies/data";

/** The parts of Ops for work outside that this person may read. */
export interface FieldMenu {
  assets: boolean;
  budget: boolean;
  inspections: boolean;
  /** Everybody can hold a key, so this follows the product, not a role. */
  keys: boolean;
  passes: boolean;
  purchases: boolean;
  schedules: boolean;
  security: boolean;
  tenancies: boolean;
  vehicles: boolean;
  work: boolean;
}

export const NO_FIELD_WORK: FieldMenu = {
  assets: false,
  schedules: false,
  budget: false,
  purchases: false,
  inspections: false,
  keys: false,
  passes: false,
  security: false,
  tenancies: false,
  vehicles: false,
  work: false,
};

/** Longer than an answer takes: a slow one costs its own menu item, not the page. */
const PATIENCE_MS = 1500;

/** The answer, or null when the product is off, fails or takes too long. */
async function inTime<T>(
  asked: Promise<T>,
  late: Promise<null>
): Promise<T | null> {
  try {
    return await Promise.race([asked, late]);
  } catch {
    return null;
  }
}

const rights = async (asked: Promise<{ can: string[] }>) =>
  new Set((await asked).can);

/** What to show in the menu. No answer means no menu item, never an error. */
export const fieldMenu = cache(async (slug: string): Promise<FieldMenu> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // One end for all, counted from here: together they never hold the page up longer.
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), PATIENCE_MS);
  });
  const held = <T>(asked: Promise<T>) => inTime(asked, late);
  try {
    const session = await held(getSession());
    if (!session) return NO_FIELD_WORK;
    const { accessToken } = session;
    const membership = await held(membershipFor(accessToken, slug));
    if (!membership) return NO_FIELD_WORK;
    const { id } = membership.organisation;
    // Each product answers for itself: one that is off or slow hides only its
    // own items.
    const [
      inspections,
      work,
      fleet,
      passes,
      tenancies,
      security,
      budget,
      purchases,
    ] = await Promise.all([
      held(
        rights(
          orgRequest(accessToken, id, inspectionMeSchema, (client) =>
            inspectionsGetMe({ client }).unwrap()
          )
        )
      ),
      held(workRights(accessToken, id)),
      held(rightsOf(accessToken, id)),
      held(rights(passMe(accessToken, id))),
      held(rights(tenancyMe(accessToken, id))),
      held(rights(guardingMe(accessToken, id))),
      held(
        budgetOn().then((on) => (on ? budgetAccess(accessToken, id) : null))
      ),
      held(purchaseAccess(accessToken, id)),
    ]);
    return {
      budget:
        budget !== null &&
        (budget.can_read_budget_requests || budget.can_manage_budget_deputy),
      purchases: Boolean(purchases),
      inspections: inspections?.has("inspections.inspections.read") ?? false,
      keys: fleet !== null,
      passes: (passes?.size ?? 0) > 0,
      security: security?.has("guarding.board.read") ?? false,
      tenancies: (tenancies?.size ?? 0) > 0,
      vehicles: fleet?.has("fleet.vehicles.read") ?? false,
      assets: work?.has("assets.read") ?? false,
      schedules: work?.has("schedules.read") ?? false,
      work: work?.has("orders.read") ?? false,
    };
  } catch {
    return NO_FIELD_WORK;
  } finally {
    clearTimeout(timer);
  }
});
