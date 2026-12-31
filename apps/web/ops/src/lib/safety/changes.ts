import "server-only";

import type { CaseDetail } from "@barrelsgd/api-client";
import type { z } from "zod";
import type { ActionResult } from "@/lib/actions";
import { organisationId } from "@/lib/actions";
import { getIncident, OpsApiError } from "@/lib/api";
import type { FormKind } from "@/lib/notice";
import type { SafetyScope } from "@/lib/safety/api";
import {
  acceptRisk,
  assessRisk,
  changeActionStatus,
  changeCaseStatus,
  createAction,
  createCase,
  decideInvestigation,
  decideWithReason,
  getCase,
  getRiskGrid,
  updateAction,
  updateCase,
  writeInvestigation,
} from "@/lib/safety/api";
import type { newIssueSchema } from "@/lib/safety/inputs";
import {
  acceptSchema,
  actionStatusSchema,
  closeSchema,
  detailsSchema,
  editActionSchema,
  factorsSchema,
  happenedSchema,
  newActionSchema,
  progressSchema,
  reopenSchema,
  returnSchema,
  riskSchema,
  seenSchema,
  stageSchema,
  waiveSchema,
  whysSchema,
} from "@/lib/safety/inputs";
import { programmeAt } from "@/lib/safety/programmes";
import {
  ACTION_LOCKED,
  API_CHANGED,
  API_GRID_CHANGED,
  API_GRID_WORDS,
  CHANGED,
  CHANGED_RISK,
  CHANGED_TEXT,
  CLOSED,
  GONE,
  GRID_CHANGED,
  GRID_WORDS_CHANGED,
  NOT_DRAFT,
  refusal,
  refused,
} from "@/lib/safety/refusals";
import type { Part } from "@/lib/safety/seen";
import { seenPrint } from "@/lib/safety/seen";
import { standing } from "@/lib/safety/standing";

function sameMinute(before: string | null, typed?: string | null): boolean {
  const minute = (at: string) => Math.floor(Date.parse(at) / 60_000);
  return Boolean(before && typed && minute(before) === minute(typed));
}

/** One kind of change: its form, the part it may overwrite, and the API call. */
interface Change<S extends z.ZodType = z.ZodType> {
  /** Why this change is not possible now, read just before it is made. */
  check?: (issue: CaseDetail, input: z.output<S>) => string | undefined;
  form: FormKind;
  /** The part the person must have seen as it is now. Adding a row overwrites nothing. */
  part?: Part;
  /**
   * What to say when that part changed, where the person may save again after
   * they read the change. A decision has none: it needs the whole record.
   */
  retry?: string;
  /** `issue` is a fresh read: its `updated_at` values go with the write. */
  run: (
    scope: SafetyScope,
    issue: CaseDetail,
    input: z.output<S>
  ) => Promise<unknown>;
  schema: S;
}

const change = <S extends z.ZodType>(c: Change<S>) => c;

/** The second of two calls failed: say what was kept. */
class HalfDone extends Error {}

const actionIn = (issue: CaseDetail, id: string) =>
  issue.actions.find((a) => a.id === id);

/** The version of an action, as FastAPI wrote it. */
const actionVersion = (issue: CaseDetail, id: string) => ({
  expected_updated_at: actionIn(issue, id)?.updated_at ?? null,
});
const issueVersion = (issue: CaseDetail) => ({
  expected_updated_at: issue.updated_at,
});
/** Null says that nobody has written an investigation yet. */
const investigationVersion = (issue: CaseDetail) => ({
  expected_updated_at: issue.investigation?.updated_at ?? null,
});

/**
 * A decision is about what was reported too. Its version goes along, so a
 * correction between our read and the write stops the decision.
 */
const reportVersion = (issue: CaseDetail) => ({
  expected_case_updated_at: issue.updated_at,
});

/** The newest rating of either kind; null says that there is none. */
const latestRating = (issue: CaseDetail) => ({
  expected_latest_id: issue.risk_assessments.at(-1)?.id ?? null,
});

/** Once an action is done it says what its checker will check, so it stays as it is. */
function mustBeOpen(issue: CaseDetail, { action }: { action: string }) {
  return actionIn(issue, action)?.status === "open" ? undefined : ACTION_LOCKED;
}

function mustBeDraft({ investigation }: CaseDetail) {
  return (investigation?.status ?? "draft") === "draft" ? undefined : NOT_DRAFT;
}

export const CHANGES = {
  stage: change({
    form: "issue-stage",
    part: "stage",
    run: (s, issue, { to }) =>
      changeCaseStatus(s, issue.id, { ...issueVersion(issue), status: to }),
    schema: stageSchema,
  }),
  close: change({
    form: "issue-close",
    part: "stage",
    run: (s, issue, input) =>
      changeCaseStatus(s, issue.id, {
        ...issueVersion(issue),
        ...latestRating(issue),
        no_risk: input.no_risk === "yes",
        reason: input.reason,
        status: "closed",
      }),
    schema: closeSchema,
  }),
  reopen: change({
    form: "issue-reopen",
    part: "stage",
    run: (s, issue, { reason }) =>
      changeCaseStatus(s, issue.id, {
        ...issueVersion(issue),
        reason,
        status: "assessing",
      }),
    schema: reopenSchema,
  }),
  details: change({
    form: "issue-details",
    part: "details",
    retry: CHANGED_TEXT,
    run: (s, issue, { description, location, occurred, title }) =>
      updateCase(s, issue.id, {
        ...issueVersion(issue),
        description,
        location,
        // The form shows whole minutes: the same minute is not a change of the time.
        ...(sameMinute(issue.occurred_at, occurred)
          ? {}
          : { occurred_at: occurred }),
        title,
      }),
    schema: detailsSchema,
  }),
  risk: change({
    form: "issue-risk",
    part: "risk",
    retry: CHANGED_RISK,
    run: (s, issue, { grid, kind, rationale, request, risk }) =>
      assessRisk(
        s,
        issue.id,
        {
          ...reportVersion(issue),
          expected_band: risk.band,
          ...(grid === undefined ? {} : { expected_grid_updated_at: grid }),
          ...latestRating(issue),
          kind,
          likelihood: risk.likelihood,
          rationale,
          severity: risk.severity,
        },
        request
      ),
    schema: riskSchema,
  }),
  accept: change({
    form: "issue-accept",
    part: "risk",
    run: (s, issue, { assessment, note }) =>
      acceptRisk(s, issue.id, assessment, {
        ...reportVersion(issue),
        expected_updated_at:
          issue.risk_assessments.find((a) => a.id === assessment)?.updated_at ??
          null,
        note,
      }),
    schema: acceptSchema,
  }),
  happened: change({
    check: mustBeDraft,
    form: "issue-investigation",
    part: "happened",
    retry: CHANGED_TEXT,
    run: (s, issue, { unsafe_acts, unsafe_conditions, what_happened }) =>
      writeInvestigation(s, issue.id, {
        ...investigationVersion(issue),
        unsafe_acts,
        unsafe_conditions,
        what_happened,
      }),
    schema: happenedSchema,
  }),
  whys: change({
    check: mustBeDraft,
    form: "issue-investigation",
    part: "whys",
    retry: CHANGED_TEXT,
    run: (s, issue, { root_cause, why_steps }) =>
      writeInvestigation(s, issue.id, {
        ...investigationVersion(issue),
        root_cause,
        why_steps,
      }),
    schema: whysSchema,
  }),
  factors: change({
    check: mustBeDraft,
    form: "issue-investigation",
    part: "factors",
    retry: CHANGED_TEXT,
    run: (s, issue, { factors }) =>
      writeInvestigation(s, issue.id, {
        ...investigationVersion(issue),
        contributing_factor_ids: factors,
      }),
    schema: factorsSchema,
  }),
  submit: change({
    form: "issue-submit",
    part: "review",
    run: (s, issue) =>
      decideInvestigation(s, issue.id, "submit", {
        ...reportVersion(issue),
        ...investigationVersion(issue),
      }),
    schema: seenSchema,
  }),
  approve: change({
    form: "issue-approve",
    part: "review",
    run: (s, issue) =>
      decideInvestigation(s, issue.id, "approve", {
        ...reportVersion(issue),
        ...investigationVersion(issue),
      }),
    schema: seenSchema,
  }),
  return: change({
    form: "issue-return",
    part: "review",
    run: (s, issue, { reason }) =>
      decideWithReason(s, issue.id, "return", {
        ...reportVersion(issue),
        ...investigationVersion(issue),
        reason,
      }),
    schema: returnSchema,
  }),
  waive: change({
    form: "issue-waive",
    part: "review",
    run: (s, issue, { reason }) =>
      decideWithReason(s, issue.id, "waiver", {
        ...reportVersion(issue),
        ...investigationVersion(issue),
        reason,
      }),
    schema: waiveSchema,
  }),
  "action-new": change({
    form: "issue-action",
    run: (s, issue, { description, due, owner, request, title }) =>
      createAction(
        s,
        issue.id,
        { description, due_date: due, owner_user_id: owner, title },
        request
      ),
    schema: newActionSchema,
  }),
  "action-edit": change({
    check: mustBeOpen,
    form: "issue-action",
    part: "action",
    retry: CHANGED_TEXT,
    run: (s, issue, { action, description, due, owner, title }) =>
      updateAction(s, issue.id, action, {
        ...actionVersion(issue, action),
        description,
        due_date: due,
        owner_user_id: owner,
        title,
      }),
    schema: editActionSchema,
  }),
  "action-progress": change({
    check: mustBeOpen,
    form: "issue-action",
    part: "action",
    retry: CHANGED_TEXT,
    run: async (s, issue, { action, note, next }) => {
      const saved = await updateAction(s, issue.id, action, {
        ...actionVersion(issue, action),
        progress_note: note,
      });
      if (next !== "done") return;
      try {
        await changeActionStatus(s, issue.id, action, {
          expected_updated_at: saved.updated_at,
          status: "done",
        });
      } catch (error) {
        throw new HalfDone(
          refused(error)
            ? "Your note is saved, but the action is not marked as done. Open the issue again and try once more."
            : "Your note is saved. We could not confirm whether the action is marked as done. Open the issue again and check."
        );
      }
    },
    schema: progressSchema,
  }),
  "action-status": change({
    form: "issue-action",
    part: "action-check",
    run: (s, issue, { action, status }) =>
      changeActionStatus(s, issue.id, action, {
        ...actionVersion(issue, action),
        ...reportVersion(issue),
        status,
      }),
    schema: actionStatusSchema,
  }),
};

export type ChangeName = keyof typeof CHANGES;

export function isChange(name: string): name is ChangeName {
  return Object.hasOwn(CHANGES, name);
}

type Input = Record<string, unknown> & { action?: string; seen?: string };

/** The part moved: say so, and where they may save again, show what it says now. */
function moved(
  { part, retry }: Change,
  issue: CaseDetail,
  input: Input
): ActionResult {
  if (!(part && retry)) return { kind: "conflict", message: CHANGED };
  return {
    again: {
      now: standing(issue, part, input),
      seen: seenPrint(issue, part, input.action),
    },
    kind: "conflict",
    message: retry,
  };
}

function whyNot(
  { check, form }: Change,
  issue: CaseDetail,
  input: Input
): string | undefined {
  if (issue.status === "closed" && form !== "issue-reopen") return CLOSED;
  return check?.(issue, input);
}

const GRID_ANSWERS: Record<string, string> = {
  [API_GRID_CHANGED]: GRID_CHANGED,
  [API_GRID_WORDS]: GRID_WORDS_CHANGED,
};

/** FastAPI refused because something moved between our read and the write. */
async function overtaken(
  error: unknown,
  scope: SafetyScope,
  wanted: Change,
  id: string,
  input: Input
): Promise<ActionResult | undefined> {
  if (!(error instanceof OpsApiError && error.status === 409)) return undefined;
  const regrid = error.detail && GRID_ANSWERS[error.detail];
  if (regrid) {
    const grid = await getRiskGrid(scope);
    return { again: { grid }, kind: "conflict", message: regrid };
  }
  if (error.detail === API_CHANGED) {
    return moved(wanted, await getCase(scope, id), input);
  }
  return undefined;
}

/**
 * Make one change to an issue. The print says whether the part is still what
 * the person saw, so two people can work on different parts. The version of the
 * same fresh read goes with the write, so nothing can slip in between.
 */
export async function changeIssue(
  accessToken: string,
  slug: string,
  target: { change: ChangeName; id: string; programme: string },
  posted: unknown
): Promise<ActionResult> {
  const wanted = CHANGES[target.change] as Change;
  const input = posted as Input;
  try {
    const orgId = await organisationId(accessToken, slug);
    if (!(orgId && programmeAt(target.programme)))
      return { kind: "failed", message: GONE, refused: true };
    const scope = {
      accessToken,
      organisationId: orgId,
      programme: target.programme,
    };
    const issue = await getCase(scope, target.id);
    const why = whyNot(wanted, issue, input);
    if (why) return { kind: "conflict", message: why };
    if (
      wanted.part &&
      seenPrint(issue, wanted.part, input.action) !== input.seen
    ) {
      return moved(wanted, issue, input);
    }
    try {
      await wanted.run(scope, issue, input);
    } catch (error) {
      // Without the second read the plain refusal is still true.
      const answer = await overtaken(
        error,
        scope,
        wanted,
        target.id,
        input
      ).catch(() => undefined);
      if (answer) return answer;
      throw error;
    }
    return { kind: "ok", message: "Saved." };
  } catch (error) {
    if (error instanceof HalfDone) {
      return { kind: "partial", message: error.message };
    }
    return refusal(error);
  }
}

/** Report an issue; its own page opens next. */
export async function reportIssue(
  accessToken: string,
  slug: string,
  input: z.output<typeof newIssueSchema>
): Promise<ActionResult> {
  try {
    const orgId = await organisationId(accessToken, slug);
    if (!(orgId && programmeAt(input.programme)))
      return { kind: "failed", message: "Choose a programme.", refused: true };
    if (input.incident) await mustSee(accessToken, orgId, input.incident);
    const issue = await createCase(
      { accessToken, organisationId: orgId, programme: input.programme },
      {
        description: input.description,
        location: input.location,
        occurred_at: input.occurred,
        source: input.incident
          ? { id: input.incident, kind: "incidents.incident" }
          : null,
        title: input.title,
      },
      input.request
    );
    return {
      kind: "ok",
      message: `${issue.reference} is reported.`,
      to: `/${encodeURIComponent(slug)}/safety/${input.programme}/${encodeURIComponent(issue.id)}`,
    };
  } catch (error) {
    return refusal(error);
  }
}

/** A closed door on the incident is a clear answer before anything is written. */
async function mustSee(accessToken: string, orgId: string, incident: string) {
  try {
    await getIncident(accessToken, orgId, incident);
  } catch (error) {
    if (error instanceof OpsApiError && [403, 404].includes(error.status)) {
      throw new OpsApiError(422, "The source record is not available to you");
    }
    throw error;
  }
}
