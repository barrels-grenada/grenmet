import "server-only";

import {
  requestSettingsPublicSchema,
  requestsGetRequestSettings,
  requestsSaveRequestSettings,
} from "@barrelsgd/api-client";
import type { ActionResult } from "@/lib/actions";
import { orgRequest } from "@/lib/api";
import { load, write } from "@/lib/org-calls";
import type { SaveSettings } from "@/lib/requests/settings-inputs";
import { settingsPrint } from "@/lib/requests/settings-inputs";

export const SETTINGS_CONFLICT =
  "Somebody else changed the settings after you opened them, so nothing was saved. Look at them again first.";
const NOT_STAFFED =
  "Nothing was saved. You are opening a form: tick that somebody reads its requests every working day.";

function read(token: string, orgId: string) {
  return orgRequest(token, orgId, requestSettingsPublicSchema, (client) =>
    requestsGetRequestSettings({ client }).unwrap()
  );
}

export function loadSettings(token: string, slug: string) {
  return load(token, slug, (orgId) => read(token, orgId));
}

export async function saveSettings(
  token: string,
  slug: string,
  { body, seen: shown, staffed }: SaveSettings
): Promise<ActionResult> {
  const result = await write(token, slug, SETTINGS_CONFLICT, async (orgId) => {
    const now = await read(token, orgId);
    // The same save sent again after a lost answer finds what it wants to save.
    if (![shown, settingsPrint(body)].includes(settingsPrint(now))) {
      return { kind: "conflict", message: SETTINGS_CONFLICT };
    }
    const { can_change: _can, ...seen } = now;
    const opens = body.open_kinds.some(
      (kind) => !now.open_kinds.includes(kind)
    );
    if (opens && !staffed)
      return { kind: "failed", message: NOT_STAFFED, refused: true };
    await orgRequest(token, orgId, requestSettingsPublicSchema, (client) =>
      requestsSaveRequestSettings({
        client,
        // FastAPI compares it again: two people can save in the same second.
        body: { ...body, seen },
      }).unwrap()
    );
    return { kind: "ok", message: "The settings are saved." };
  });
  return result.kind === "conflict" &&
    result.message === "The settings changed after they were read"
    ? { kind: "conflict", message: SETTINGS_CONFLICT }
    : result;
}
