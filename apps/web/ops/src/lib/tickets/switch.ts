import "server-only";

import { switchedOn } from "@barrelsgd/auth/server";
import { cache } from "react";
import { getAuthConfig } from "@/lib/auth-config";

/** The release switch (docs/agents/landing-switched-off.md, #5245). */
const TICKETS = "ops-tickets";

/** Whether tickets are switched on here; an error reads as off. */
export const ticketsOn = cache(async (): Promise<boolean> => {
  const on = await switchedOn(getAuthConfig(), [TICKETS], () => {
    // Read as off; the next page asks again.
  });
  return on.has(TICKETS);
});
