import "server-only";

import {
  answerPublicSchema,
  inspectionDetailSchema,
  inspectionsGetInspection,
  inspectionsGetToday,
  inspectionsListTemplates,
  inspectionsSendAnswer,
  inspectionsStartInspection,
  templateListSchema,
  todaySchema,
} from "@barrelsgd/api-client";
import { OpsApiError, orgRequest, safeId } from "@/lib/api";
import type { AnswerForm } from "@/lib/inspections/answer";
import { answerBody, answerProblem } from "@/lib/inspections/answer";
import type { StartInspection } from "@/lib/inspections/inputs";
import { SAVED_ALREADY, STALE_FORM } from "@/lib/once";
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

/** FastAPI's words when one key comes with two answers (`execution.py`). */
const KEY_USED = "This client_key sent a different answer";
export const ANSWER_CONFLICT =
  "This inspection changed since you opened it. Look at it as it is now.";
const NEWER_COUNTS =
  "Saved, but somebody gave this point a later answer, and that one counts. Look at it as it is now.";

export function recordAnswer(
  token: string,
  slug: string,
  id: string,
  input: AnswerForm
) {
  return write(token, slug, ANSWER_CONFLICT, async (orgId) => {
    const path = { inspection_id: safeId(id) };
    const { sections } = await orgRequest(
      token,
      orgId,
      inspectionDetailSchema,
      (client) => inspectionsGetInspection({ client, path }).unwrap()
    );
    const criterion = sections
      .flatMap((section) => section.criteria)
      .find((point) => point.key === input.criterion);
    if (!criterion) return { kind: "failed", message: STALE_FORM };
    const problem = answerProblem(criterion, input);
    if (problem) return { kind: "failed", message: problem };
    const body = {
      ...answerBody(criterion, input),
      client_key: input.request ?? crypto.randomUUID(),
      client_time: input.at ?? new Date().toISOString(),
    };
    try {
      const saved = await orgRequest(
        token,
        orgId,
        answerPublicSchema,
        (client) => inspectionsSendAnswer({ body, client, path }).unwrap()
      );
      return saved.replaced
        ? { kind: "conflict", message: NEWER_COUNTS }
        : { kind: "ok", message: "The answer is saved." };
    } catch (error) {
      if (error instanceof OpsApiError && error.detail === KEY_USED) {
        return { kind: "conflict", message: SAVED_ALREADY };
      }
      throw error;
    }
  });
}
