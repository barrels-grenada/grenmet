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
import { getSession } from "@/lib/session";

/** The parts of Ops for work outside that this person may read. */
export interface FieldMenu {
  inspections: boolean;
  work: boolean;
}

export const NO_FIELD_WORK: FieldMenu = { inspections: false, work: false };

/** Each product answers for itself: one that is off hides only its own item. */
async function holds(
  asked: Promise<{ can: string[] }>,
  key: string
): Promise<boolean> {
  try {
    return (await asked).can.includes(key);
  } catch {
    return false;
  }
}

/** What to show in the menu. No answer means no menu item, never an error. */
export const fieldMenu = cache(async (slug: string): Promise<FieldMenu> => {
  try {
    const session = await getSession();
    if (!session) return NO_FIELD_WORK;
    const { accessToken } = session;
    const membership = await membershipFor(accessToken, slug);
    if (!membership) return NO_FIELD_WORK;
    const { id } = membership.organisation;
    const [inspections, work] = await Promise.all([
      holds(
        orgRequest(accessToken, id, inspectionMeSchema, (client) =>
          inspectionsGetMe({ client }).unwrap()
        ),
        "inspections.inspections.read"
      ),
      holds(
        orgRequest(accessToken, id, workOrderMeSchema, (client) =>
          workordersGetMe({ client }).unwrap()
        ),
        "workorders.orders.read"
      ),
    ]);
    return { inspections, work };
  } catch {
    return NO_FIELD_WORK;
  }
});

/** Longer than an answer takes: a slow one costs two menu items, not the page. */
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
