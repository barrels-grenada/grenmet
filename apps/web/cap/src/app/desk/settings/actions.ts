"use server";

import type { CapSettingsPublic } from "@barrelsgd/api-client";
import { capSettingsUpdateSchema } from "@barrelsgd/api-client";
import type { DeskActionResult } from "@/lib/desk/actions";
import { failedAction, runDeskAction } from "@/lib/desk/actions";
import { patchCapSettings } from "@/lib/desk/admin-writes";
import { describeInvalidInput } from "@/lib/desk/errors";

/**
 * Saves the CAP sender settings. The browser sends untrusted input, so it is
 * parsed with the generated schema before anything reaches FastAPI. FastAPI
 * still checks `cap.settings.manage`.
 */
export async function saveCapSettings(
  input: unknown
): Promise<DeskActionResult<CapSettingsPublic>> {
  const parsed = capSettingsUpdateSchema.safeParse(input);
  if (!parsed.success) {
    return failedAction(describeInvalidInput(parsed.error.issues));
  }
  const result = await runDeskAction("settingsManage", (accessToken) =>
    patchCapSettings(accessToken, parsed.data)
  );
  return result;
}
