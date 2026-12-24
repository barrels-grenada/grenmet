import "server-only";

import { inspectionsListTemplates } from "@barrelsgd/api-client";
import { cache } from "react";
import { membershipFor } from "@/lib/actions";
import { send } from "@/lib/api";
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
    await send(accessToken, membership.organisation.id, (client) =>
      inspectionsListTemplates({ client, query: { size: 1 } }).unwrap()
    );
    return { inspections: true };
  } catch {
    return NO_FIELD_WORK;
  }
});
