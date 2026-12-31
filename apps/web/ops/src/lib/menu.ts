import "server-only";

import {
  requestsListRequests,
  senderRequestPageSchema,
} from "@barrelsgd/api-client";
import { cache } from "react";
import { membershipFor } from "@/lib/actions";
import { orgRequest } from "@/lib/api";
import { hasSafety } from "@/lib/safety/load";

/** The menu items most people have no access to. */
export interface OpsMenu {
  requests: boolean;
  safety: boolean;
}

/** Whether to show Requests in the menu. No answer means no menu item, never an error. */
export const hasRequests = cache(
  async (accessToken: string, slug: string): Promise<boolean> => {
    try {
      const membership = await membershipFor(accessToken, slug);
      if (!membership) return false;
      await orgRequest(
        accessToken,
        membership.organisation.id,
        senderRequestPageSchema,
        (client) =>
          requestsListRequests({ client, query: { size: 1 } }).unwrap()
      );
      return true;
    } catch {
      return false;
    }
  }
);

export async function menuFor(
  accessToken: string,
  slug: string
): Promise<OpsMenu> {
  const [requests, safety] = await Promise.all([
    hasRequests(accessToken, slug),
    hasSafety(accessToken, slug),
  ]);
  return { requests, safety };
}
