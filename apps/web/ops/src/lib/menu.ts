import "server-only";

import {
  requestsListRequests,
  senderRequestPageSchema,
} from "@barrelsgd/api-client";
import { cache } from "react";
import { membershipFor } from "@/lib/actions";
import { orgRequest } from "@/lib/api";
import { getSession } from "@/lib/session";

/** Whether to show Requests in the menu. No answer means no menu item, never an error. */
export const hasRequests = cache(async (slug: string): Promise<boolean> => {
  try {
    const session = await getSession();
    if (!session) return false;
    const { accessToken } = session;
    const membership = await membershipFor(accessToken, slug);
    if (!membership) return false;
    await orgRequest(
      accessToken,
      membership.organisation.id,
      senderRequestPageSchema,
      (client) => requestsListRequests({ client, query: { size: 1 } }).unwrap()
    );
    return true;
  } catch {
    return false;
  }
});
