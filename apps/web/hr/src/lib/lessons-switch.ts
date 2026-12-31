import "server-only";

import { switchedOn } from "@barrelsgd/auth/server";
import { cache } from "react";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

const KEY = "hr-training-course";

/**
 * Whether the lessons are switched on here (`TRAINING_COURSE` in the API's
 * `releases.py`; docs/agents/landing-switched-off.md). An error reads as off.
 */
export const lessonsOn = cache(async (): Promise<boolean> => {
  const on = await switchedOn(getAuthConfig(), [KEY], (error) =>
    reportError(error, "release-switches")
  );
  return on.has(KEY);
});
