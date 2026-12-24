import "server-only";

import {
  inspectionDetailSchema,
  inspectionsGetInspection,
  inspectionsGetToday,
  inspectionsListTemplates,
  inspectionsStartInspection,
  templateListSchema,
  todaySchema,
} from "@barrelsgd/api-client";
import { orgRequest, safeId } from "@/lib/api";
import type { StartInspection } from "@/lib/inspections/inputs";
import { load, write } from "@/lib/org-calls";

/** What a 409 means when the API gave no words; also for scripts-off notices. */
export const START_CONFLICT =
  "That inspection was started already, or its checklist changed. Look at the list as it is now.";

/** The most checklists FastAPI gives at once. */
const TEMPLATES = 100;

/** Today's rounds, and the published checklists by id. */
export function loadToday(token: string, slug: string) {
  return load(token, slug, async (orgId) => {
    const [today, templates] = await Promise.all([
      orgRequest(token, orgId, todaySchema, (client) =>
        inspectionsGetToday({ client }).unwrap()
      ),
      orgRequest(token, orgId, templateListSchema, (client) =>
        inspectionsListTemplates({
          client,
          query: { size: TEMPLATES },
        }).unwrap()
      ),
    ]);
    return { templates: templates.data, today };
  });
}

export function loadInspection(token: string, slug: string, id: string) {
  return load(token, slug, (orgId) => {
    const path = { inspection_id: safeId(id) };
    return orgRequest(token, orgId, inspectionDetailSchema, (client) =>
      inspectionsGetInspection({ client, path }).unwrap()
    );
  });
}

export function startInspection(
  token: string,
  slug: string,
  { request, template, ...input }: StartInspection
) {
  return write(token, slug, START_CONFLICT, async (orgId) => {
    // The same key again answers with the inspection it made.
    const body = { ...input, ...template, client_key: request };
    const started = await orgRequest(
      token,
      orgId,
      inspectionDetailSchema,
      (client) => inspectionsStartInspection({ client, body }).unwrap()
    );
    const to = `/${encodeURIComponent(slug)}/inspections/${encodeURIComponent(started.id)}`;
    return { kind: "ok", message: "The inspection is started.", to };
  });
}
