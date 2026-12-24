import "server-only";

import { switchedOn as readSwitches } from "@barrelsgd/auth/server";
import { cache } from "react";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

// `cache` compares arguments by identity, so it gets the keys as one string.
const read = cache((keys: string) =>
  readSwitches(getAuthConfig(), keys ? keys.split(",") : [], (error) =>
    reportError(error, "release-switches")
  )
);

/**
 * Which of these release switches are on; an error reads as off. The menu, a page
 * and a panel that ask for the same keys share one request and one answer.
 */
export function switchedOn(
  keys: readonly string[]
): Promise<ReadonlySet<string>> {
  return read([...new Set(keys)].sort().join(","));
}
