"use server";

import type { CapSettingsPublic } from "@barrelsgd/api-client";
import type { DeskActionResult } from "@/lib/desk/actions";
import { withRefusalTitle } from "@/lib/desk/actions";
import { saveCapSettings } from "../actions";

/**
 * Replaces the list of offices to tell and nothing else in the CAP settings.
 * `saveCapSettings` checks the input, the gate and `cap.settings.manage`.
 */
export async function saveOfficesToTell(
  offices: unknown
): Promise<DeskActionResult<CapSettingsPublic>> {
  return withRefusalTitle(
    // A missing list must not pass as "change nothing" and read as saved.
    await saveCapSettings({ offices_to_tell: offices ?? "missing" }),
    "The list could not be saved."
  );
}
