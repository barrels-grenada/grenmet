import "server-only";

import { organisationsMyTeamCapabilities } from "@barrelsgd/api-client";
import { apiOptions } from "@/lib/api";
import { reportError } from "@/lib/report-error";
import { resolveOrgContext } from "./org-context";

/**
 * Whether the signed-in member holds the door-scanning key (`events.door.scan`)
 * in their organisation, so the door page can hide Open Scan up front (#4044).
 * `true` or `false` only when the API said so; `null` when it could not be asked
 * (signed out, no organisation, API error), and the button then stays: the API
 * still refuses the open and the button goes away on that answer.
 */
export async function canScanDoors(): Promise<boolean | null> {
  const context = await resolveOrgContext();
  if (!context.ok) {
    return null;
  }
  try {
    const capabilities = await organisationsMyTeamCapabilities({
      ...(await apiOptions(context.accessToken)),
      headers: { "X-Barrels-Organisation": context.organisationId },
    }).unwrap();
    return capabilities.can_scan_doors;
  } catch (error) {
    reportError(error, "events-scan-access");
    return null;
  }
}
