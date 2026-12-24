import "server-only";

import { inspectionsListTemplates } from "@barrelsgd/api-client";
import { cache } from "react";
import { membershipFor } from "@/lib/actions";
import { send } from "@/lib/api";
import { rightsOf } from "@/lib/fleet/data";
import { getSession } from "@/lib/session";

/** The parts of Ops for work outside that this person may read. */
export interface FieldMenu {
  inspections: boolean;
  vehicles: boolean;
}

export const NO_FIELD_WORK: FieldMenu = { inspections: false, vehicles: false };

/** What to show in the menu. No answer means no menu item, never an error. */
export const fieldMenu = cache(async (slug: string): Promise<FieldMenu> => {
  try {
    const session = await getSession();
    if (!session) return NO_FIELD_WORK;
    const { accessToken } = session;
    const membership = await membershipFor(accessToken, slug);
    if (!membership) return NO_FIELD_WORK;
    const { id } = membership.organisation;
    const [inspections, vehicles] = await Promise.all([
      send(accessToken, id, (client) =>
        inspectionsListTemplates({ client, query: { size: 1 } }).unwrap()
      ).then(
        () => true,
        () => false
      ),
      rightsOf(accessToken, id).then(
        (can) => can.has("fleet.vehicles.read"),
        () => false
      ),
    ]);
    return { inspections, vehicles };
  } catch {
    return NO_FIELD_WORK;
  }
});
