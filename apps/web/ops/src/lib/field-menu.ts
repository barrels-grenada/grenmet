import "server-only";

import { inspectionMeSchema, inspectionsGetMe } from "@barrelsgd/api-client";
import { cache } from "react";
import { membershipFor } from "@/lib/actions";
import { orgRequest } from "@/lib/api";
import { getSession } from "@/lib/session";

/** The parts of Ops for work outside that this person may read. */
export interface FieldMenu {
  inspections: boolean;
}

export const NO_FIELD_WORK: FieldMenu = { inspections: false };

/** What to show in the menu. No answer means no menu item, never an error. */
export const fieldMenu = cache(async (slug: string): Promise<FieldMenu> => {
  try {
    const session = await getSession();
    if (!session) return NO_FIELD_WORK;
    const { accessToken } = session;
    const membership = await membershipFor(accessToken, slug);
    if (!membership) return NO_FIELD_WORK;
    const { can } = await orgRequest(
      accessToken,
      membership.organisation.id,
      inspectionMeSchema,
      (client) => inspectionsGetMe({ client }).unwrap()
    );
    return { inspections: can.includes("inspections.inspections.read") };
  } catch {
    return NO_FIELD_WORK;
  }
});
