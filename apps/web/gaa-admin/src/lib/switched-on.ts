import "server-only";

import { switchedOn as readSwitches } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

/** Which of these release switches are on; an error reads as off. */
export function switchedOn(
  keys: readonly string[]
): Promise<ReadonlySet<string>> {
  return readSwitches(getAuthConfig(), keys, (error) =>
    reportError(error, "release-switches")
  );
}
