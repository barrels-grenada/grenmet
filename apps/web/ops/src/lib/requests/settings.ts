import "server-only";

import {
  requestSettingsPublicSchema,
  requestsGetRequestSettings,
  requestsSaveRequestSettings,
} from "@barrelsgd/api-client";
import { orgRequest } from "@/lib/api";
import { load, write } from "@/lib/reports";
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

export function saveSettings(
  token: string,
  slug: string,
  { body, seen, staffed }: SaveSettings
) {
  return write(token, slug, SETTINGS_CONFLICT, async (orgId) => {
    const now = await read(token, orgId);
    if (settingsPrint(now) !== seen) {
      return { kind: "conflict", message: SETTINGS_CONFLICT };
    }
    const opens = body.open_kinds.some(
      (kind) => !now.open_kinds.includes(kind)
    );
    if (opens && !staffed)
      return { kind: "failed", message: NOT_STAFFED, refused: true };
    await orgRequest(token, orgId, requestSettingsPublicSchema, (client) =>
      requestsSaveRequestSettings({ client, body }).unwrap()
    );
    return { kind: "ok", message: "The settings are saved." };
  });
}
