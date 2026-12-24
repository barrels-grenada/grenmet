"use server";

import type { CapSettingsPublic } from "@barrelsgd/api-client";
import type { DeskActionResult } from "@/lib/desk/actions";
import { failedAction, withRefusalTitle } from "@/lib/desk/actions";
import { saveCapSettings } from "../actions";

/**
 * Replaces the list of offices to tell and nothing else in the CAP settings.
 * `before` is the list the change started from: FastAPI refuses the save when
 * someone else has changed it since.
 * `saveCapSettings` checks the input, the gate and `cap.settings.manage`.
 */
export async function saveOfficesToTell(
  offices: unknown,
  before: unknown
): Promise<DeskActionResult<CapSettingsPublic>> {
  const title = "The list could not be saved.";
  // A missing list must not pass as "change nothing" and read as saved.
  const result = await saveCapSettings({
    offices_to_tell: offices ?? "missing",
    offices_to_tell_before: before ?? "missing",
  });
  // The desk's usual words for a 409 are about an alert, not about this list.
  if (!result.ok && result.error.status === 409) {
    return failedAction({ ...result.error, title });
  }
  return withRefusalTitle(result, title);
}
