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
  /** Everybody can hold a key, so this follows the product, not a role. */
  keys: boolean;
  vehicles: boolean;
}

export const NO_FIELD_WORK: FieldMenu = {
  inspections: false,
  keys: false,
  vehicles: false,
};

/** What to show in the menu. No answer means no menu item, never an error. */
export const fieldMenu = cache(async (slug: string): Promise<FieldMenu> => {
  try {
    const session = await getSession();
    if (!session) return NO_FIELD_WORK;
    const { accessToken } = session;
    const membership = await membershipFor(accessToken, slug);
    if (!membership) return NO_FIELD_WORK;
    const { id } = membership.organisation;
    const [inspections, fleet] = await Promise.all([
      send(accessToken, id, (client) =>
        inspectionsListTemplates({ client, query: { size: 1 } }).unwrap()
      ).then(
        () => true,
        () => false
      ),
      rightsOf(accessToken, id).then(
        (can) => ({ keys: true, vehicles: can.has("fleet.vehicles.read") }),
        () => ({ keys: false, vehicles: false })
      ),
    ]);
    return { inspections, ...fleet };
  } catch {
    return NO_FIELD_WORK;
  }
});
