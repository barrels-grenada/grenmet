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
 * Which of these release switches are on; an error reads as off. Calls in one page
 * view with exactly the same keys, in any order, share one request and one answer.
 * The menu asks for all its keys at once, so a page that asks for one of several
 * makes its own request.
 */
export function switchedOn(
  keys: readonly string[]
): Promise<ReadonlySet<string>> {
  return read([...new Set(keys)].sort().join(","));
}
