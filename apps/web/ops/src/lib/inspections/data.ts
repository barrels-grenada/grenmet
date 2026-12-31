import "server-only";

import type {
  AnswerPublic,
  Criterion,
  InspectionDetail,
} from "@barrelsgd/api-client";
import {
  answerPublicSchema,
  correctionPublicSchema,
  inspectionDetailSchema,
  inspectionMeSchema,
  inspectionsAddCorrection,
  inspectionsFinishInspection,
  inspectionsGetInspection,
  inspectionsGetMe,
  inspectionsGetTemplate,
  inspectionsGetToday,
  inspectionsListPlaces,
  inspectionsListTemplates,
  inspectionsSendAnswer,
  inspectionsSetInspectionPaused,
  inspectionsStartInspection,
  placeListSchema,
  templateDetailSchema,
  templateListSchema,
  todaySchema,
} from "@barrelsgd/api-client";
import { z } from "zod";
import type { ActionResult } from "@/lib/actions";
import { OpsApiError, orgRequest, safeId } from "@/lib/api";
import type { AnswerForm } from "@/lib/inspections/answer";
import { answerBody, answerProblem, undecided } from "@/lib/inspections/answer";
import type {
  CorrectionInput,
  FinishInspection,
  StartInspection,
} from "@/lib/inspections/inputs";
import { INSPECTION_SUBJECT } from "@/lib/inspections/pages";
import { answerWords, WHO_DECIDES } from "@/lib/inspections/words";
import { SAVED_ALREADY, STALE_FORM } from "@/lib/once";
import { load, write } from "@/lib/org-calls";

/** What a 409 means when the API gave no words; also for scripts-off notices. */
export const START_CONFLICT =
  "That inspection was started already, or its checklist changed. Look at the list as it is now.";

/** The most checklists FastAPI gives at once. */
const TEMPLATES = 100;

const todayWithStartSchema = todaySchema.extend({
  occurrences: todaySchema.shape.occurrences.element
    .extend({
      earliest_start_at: z.iso.datetime({ offset: true }).optional(),
    })
    .array(),
});

/** The keys of this product that the person holds; FastAPI checks each again. */
async function keysOf(token: string, orgId: string) {
  const { can } = await orgRequest(token, orgId, inspectionMeSchema, (client) =>
    inspectionsGetMe({ client }).unwrap()
  );
  const oneOf = (...keys: string[]) => keys.some((key) => can.includes(key));
  return {
    checklists: oneOf(
      "inspections.templates.write",
      "inspections.templates.publish"
    ),
    correct: can.includes("inspections.inspections.correct"),
    findings: can.includes("inspections.findings.read"),
    finish: can.includes("inspections.inspections.finish"),
    persons: can.includes("inspections.persons.read"),
    plans: can.includes("inspections.plans.write"),
    write: can.includes("inspections.inspections.write"),
  };
}

/** Suggestions only: the page works without them. */
async function placesOf(token: string, orgId: string): Promise<string[]> {
  try {
    const places = await orgRequest(token, orgId, placeListSchema, (client) =>
      inspectionsListPlaces({ client }).unwrap()
    );
    return places.data;
  } catch {
    return [];
  }
}

/** Today's rounds, the published checklists and the places used before. */
export function loadToday(token: string, slug: string) {
  return load(token, slug, async (orgId) => {
    const [today, templates, may, places] = await Promise.all([
      orgRequest(token, orgId, todayWithStartSchema, (client) =>
        inspectionsGetToday({ client }).unwrap()
      ),
      orgRequest(token, orgId, templateListSchema, (client) =>
        inspectionsListTemplates({
          client,
          query: { size: TEMPLATES },
        }).unwrap()
      ),
      keysOf(token, orgId),
      placesOf(token, orgId),
    ]);
    const listed = new Set(templates.data.map(({ id }) => id));
    const missing = new Set(
      today.occurrences
        .filter(
          (round) => !(round.inspection_id || listed.has(round.template_id))
        )
        .map((round) => round.template_id)
    );
    const referenced = may.write
      ? await Promise.all(
          [...missing].map((template_id) =>
            orgRequest(token, orgId, templateDetailSchema, (client) =>
              inspectionsGetTemplate({ client, path: { template_id } }).unwrap()
            )
          )
        )
      : [];
    return {
      may,
      places,
      templates: [...templates.data, ...referenced],
      today,
    };
  });
}

export function loadInspection(token: string, slug: string, id: string) {
  return load(token, slug, async (orgId) => {
    const path = { inspection_id: safeId(id) };
    const [inspection, may] = await Promise.all([
      orgRequest(token, orgId, inspectionDetailSchema, (client) =>
        inspectionsGetInspection({ client, path }).unwrap()
      ),
      keysOf(token, orgId),
    ]);
    return { inspection, may };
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
/** FastAPI's words when the page did not show the answer that counts now. */
const NEWER_THERE = "This point has another answer by now";
export const NOT_YOURS =
  "Nothing was saved: this point has another answer by now. It is shown above, and yours is still here. Save again only if yours should count instead.";
/** The same where not everybody may decide: the page says who may. */
const NOT_YOURS_PERSON =
  "Nothing was saved: this point has another answer by now. It is shown above, and yours is still here.";
/** FastAPI's words when the fault is hidden from this person. */
const WITHHELD = "Somebody who may read this fault has to decide about it";
/** The same for a browser without scripts, on a page of its own. */
export const NOT_YOURS_PLAIN =
  "This point has another answer by now. If yours should count instead, go back to the page and enter it again.";
/** The answer that stands there could not be read; the next save tries again. */
const NOT_SHOWN =
  "Nothing was saved: this point has another answer by now, and it could not be shown. Save again to see it here, or look at the page as it is now.";
const NEWER_COUNTS =
  "This was saved already, but somebody gave this point a later answer, and that one counts. Look at it as it is now.";

/** How far ahead a device's time may be before the server's own time counts. */
const AHEAD_MS = 5 * 60_000;

/** The newest answer counts, so a time in the future would outlast every later one. */
function answeredAt(at: string | undefined): string {
  const now = Date.now();
  return at && Date.parse(at) <= now + AHEAD_MS
    ? at
    : new Date(now).toISOString();
}

/** Nothing was saved, also when the answer that stands there cannot be read. */
async function overtaken(
  read: () => Promise<InspectionDetail>,
  criterion: Criterion
): Promise<ActionResult> {
  const now = await read().catch(() => null);
  const answer = now?.answers.find(
    (one) => one.criterion_key === criterion.key
  );
  if (!(now && answer)) return { kind: "conflict", message: NOT_SHOWN };
  const faults = undecided(now, criterion.key);
  const said = (one: AnswerPublic) =>
    [answerWords(criterion, one), one.note].filter(Boolean).join("\n");
  return {
    again: {
      answer,
      faults,
      now: [
        { label: criterion.label, text: said(answer) },
        ...faults.map((one) => ({ label: "Reported too", text: said(one) })),
      ],
    },
    kind: "conflict",
    message: now.subject?.kind === "person_work" ? NOT_YOURS_PERSON : NOT_YOURS,
  };
}

/** What FastAPI's refusal means for the person, or null when it is no refusal. */
function answerRefused(
  error: unknown,
  read: () => Promise<InspectionDetail>,
  criterion: Criterion
): ActionResult | Promise<ActionResult> | null {
  const said = error instanceof OpsApiError ? error.detail : undefined;
  if (said === KEY_USED) return { kind: "conflict", message: SAVED_ALREADY };
  if (said === WITHHELD) {
    return {
      kind: "failed",
      message: `Nothing was saved. ${WHO_DECIDES}`,
      refused: true,
    };
  }
  return said === NEWER_THERE ? overtaken(read, criterion) : null;
}

export function recordAnswer(
  token: string,
  slug: string,
  id: string,
  input: AnswerForm
) {
  return write(token, slug, ANSWER_CONFLICT, async (orgId) => {
    const path = { inspection_id: safeId(id) };
    const read = () =>
      orgRequest(token, orgId, inspectionDetailSchema, (client) =>
        inspectionsGetInspection({ client, path }).unwrap()
      );
    const criterion = (await read()).sections
      .flatMap((section) => section.criteria)
      .find((point) => point.key === input.criterion);
    if (!criterion) {
      return { kind: "failed", message: STALE_FORM, refused: true };
    }
    const problem = answerProblem(criterion, input);
    if (problem) return { kind: "failed", message: problem, refused: true };
    const body = {
      ...answerBody(criterion, input),
      client_key: input.request ?? crypto.randomUUID(),
      client_time: answeredAt(input.at),
      seen_key: input.seen,
      ...(input.seen_faults?.length ? { seen_faults: input.seen_faults } : {}),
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
      const refusal = await answerRefused(error, read, criterion);
      if (refusal) return refusal;
      throw error;
    }
  });
}

/** FastAPI's words for a finish that it refuses (`execution.py`), and ours. */
const ANSWERS_CHANGED = "The answers are not the ones that were seen";
const STILL_NEEDED = "Still needed";
export const FINISH_CONFLICT =
  "An answer was added or changed since you opened this page. Read it again before you sign.";
export const FAULT_WAITS =
  "Nothing was signed: a fault was reported at a point that has another answer, and nobody has decided about it. Read this page again: at that point it says who can.";
const WAITS = "(decision)";
const NEEDS_MORE =
  "Some points still need an answer, a note or a photo. Read this page again to see which.";

export function finishInspection(
  token: string,
  slug: string,
  id: string,
  body: FinishInspection
) {
  return write(token, slug, FINISH_CONFLICT, async (orgId) => {
    const path = { inspection_id: safeId(id) };
    try {
      // Finishing a finished inspection again changes nothing.
      await orgRequest(token, orgId, inspectionDetailSchema, (client) =>
        inspectionsFinishInspection({ body, client, path }).unwrap()
      );
    } catch (error) {
      const said = error instanceof OpsApiError ? (error.detail ?? "") : "";
      if (said === ANSWERS_CHANGED) {
        return { kind: "conflict", message: FINISH_CONFLICT };
      }
      if (said.startsWith(STILL_NEEDED)) {
        const message = said.includes(WAITS) ? FAULT_WAITS : NEEDS_MORE;
        return { kind: "conflict", message };
      }
      throw error;
    }
    const to = `/${encodeURIComponent(slug)}/inspections/${encodeURIComponent(id)}`;
    return { kind: "ok", message: "The inspection is finished.", to };
  });
}

/** Pausing a paused inspection changes nothing; a finished one takes neither. */
export const PAUSE_CONFLICT =
  "This inspection is finished already. Look at it as it is now.";
const LOCKED = "An inspection that is finished";

export function setPaused(
  token: string,
  slug: string,
  id: string,
  paused: boolean
) {
  return write(token, slug, PAUSE_CONFLICT, async (orgId) => {
    const path = { inspection_id: safeId(id) };
    const body = { paused };
    try {
      await orgRequest(token, orgId, inspectionDetailSchema, (client) =>
        inspectionsSetInspectionPaused({ body, client, path }).unwrap()
      );
    } catch (error) {
      if (error instanceof OpsApiError && error.detail?.startsWith(LOCKED)) {
        return { kind: "conflict", message: PAUSE_CONFLICT };
      }
      throw error;
    }
    const form = paused ? "inspection-pause" : "inspection-resume";
    return { kind: "ok", message: INSPECTION_SUBJECT[form] };
  });
}

/** FastAPI's words when one key comes with two corrections (`execution.py`). */
const CORRECTION_SENT = "This client_key sent another correction";
export const CORRECTION_CONFLICT =
  "The correction was not saved. Look at the inspection as it is now.";

/** Unlike other records, a correction cannot be changed afterwards. */
export const CORRECTION_SAVED_ALREADY =
  "This correction was saved already, with the words you sent the first time. Look at it in a new tab. If more is wrong, add another correction there.";

export function addCorrection(
  token: string,
  slug: string,
  id: string,
  { criterion, request, text }: CorrectionInput
) {
  return write(token, slug, CORRECTION_CONFLICT, async (orgId) => {
    const path = { inspection_id: safeId(id) };
    // The same key again answers with the correction it made.
    const body = {
      client_key: request,
      criterion_key: criterion ?? null,
      text,
    };
    try {
      await orgRequest(token, orgId, correctionPublicSchema, (client) =>
        inspectionsAddCorrection({ body, client, path }).unwrap()
      );
    } catch (error) {
      if (error instanceof OpsApiError && error.detail === CORRECTION_SENT) {
        return { kind: "conflict", message: CORRECTION_SAVED_ALREADY };
      }
      throw error;
    }
    return {
      kind: "ok",
      message: INSPECTION_SUBJECT["inspection-correction"],
    };
  });
}
