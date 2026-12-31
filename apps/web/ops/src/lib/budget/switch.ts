import "server-only";

import { switchedOn } from "@barrelsgd/auth/server";
import { cache } from "react";
import { getAuthConfig } from "@/lib/auth-config";

const BUDGET = "ops-budget";

export const budgetOn = cache(async (): Promise<boolean> => {
  const on = await switchedOn(getAuthConfig(), [BUDGET], () => {
    // Read as off; the next page asks again.
  });
  return on.has(BUDGET);
});
