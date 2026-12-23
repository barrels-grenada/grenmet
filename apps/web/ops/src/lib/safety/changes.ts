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
  CHANGED,
  GONE,
  GRID_CHANGED,
  refusal,
  refused,
} from "@/lib/safety/refusals";
import type { Part } from "@/lib/safety/seen";
import { seenPrint } from "@/lib/safety/seen";

/** One kind of change: its form, the part it may overwrite, and the API call. */
interface Change<S extends z.ZodType = z.ZodType> {
  /** Why this change is not possible now, read just before it is made. */
  check?: (
    scope: SafetyScope,
    issue: CaseDetail,
    input: z.output<S>
  ) => Promise<string | undefined> | string | undefined;
  form: FormKind;
  /** The part the person must have seen as it is now. Adding a row overwrites nothing. */
  part?: Part;
  run: (scope: SafetyScope, id: string, input: z.output<S>) => Promise<unknown>;
  schema: S;
}

const change = <S extends z.ZodType>(c: Change<S>) => c;

/** The second of two calls failed: say what was kept. */
class HalfDone extends Error {}

/** Once an action is done it says what its checker will check, so it stays as it is. */
function mustBeOpen(
  _: SafetyScope,
  issue: CaseDetail,
  { action }: { action: string }
) {
  return issue.actions.find((a) => a.id === action)?.status === "open"
    ? undefined
    : ACTION_LOCKED;
}

export const CHANGES = {
  stage: change({
    form: "issue-stage",
    part: "stage",
    run: (s, id, { to }) => changeCaseStatus(s, id, { status: to }),
    schema: stageSchema,
  }),
  close: change({
    form: "issue-close",
    part: "stage",
    run: (s, id, input) =>
      changeCaseStatus(s, id, {
        no_risk: input.no_risk === "yes",
        reason: input.reason,
        status: "closed",
      }),
    schema: closeSchema,
  }),
  reopen: change({
    form: "issue-reopen",
    part: "stage",
    run: (s, id, { reason }) =>
      changeCaseStatus(s, id, { reason, status: "assessing" }),
    schema: reopenSchema,
  }),
  details: change({
    form: "issue-details",
    part: "details",
    run: (s, id, { description, location, occurred, title }) =>
      updateCase(s, id, {
        description,
        location,
        occurred_at: occurred,
        title,
      }),
    schema: detailsSchema,
  }),
  risk: change({
    // FastAPI records today's level of the square; it must be the one shown.
    check: async (s, _, { risk }) => {
      const [square = "", shown] = risk.split(".");
      const grid = await getRiskGrid(s);
      return grid.cells[square] === shown ? undefined : GRID_CHANGED;
    },
    form: "issue-risk",
    part: "risk",
    run: (s, id, { kind, rationale, risk }) =>
      assessRisk(s, id, {
        kind,
        likelihood: Number(risk.slice(0, 1)),
        rationale,
        severity: risk.slice(1, 2),
      }),
    schema: riskSchema,
  }),
  accept: change({
    form: "issue-accept",
    part: "risk",
    run: (s, id, { assessment, note }) => acceptRisk(s, id, assessment, note),
    schema: acceptSchema,
  }),
  happened: change({
    form: "issue-investigation",
    part: "happened",
    run: (s, id, { unsafe_acts, unsafe_conditions, what_happened }) =>
      writeInvestigation(s, id, {
        unsafe_acts,
        unsafe_conditions,
        what_happened,
      }),
    schema: happenedSchema,
  }),
  whys: change({
    form: "issue-investigation",
    part: "whys",
    run: (s, id, { root_cause, why_steps }) =>
      writeInvestigation(s, id, { root_cause, why_steps }),
    schema: whysSchema,
  }),
  factors: change({
    form: "issue-investigation",
    part: "factors",
    run: (s, id, { factors }) =>
      writeInvestigation(s, id, { contributing_factor_ids: factors }),
    schema: factorsSchema,
  }),
  submit: change({
    form: "issue-submit",
    part: "review",
    run: (s, id) => decideInvestigation(s, id, "submit"),
    schema: seenSchema,
  }),
  approve: change({
    form: "issue-approve",
    part: "review",
    run: (s, id) => decideInvestigation(s, id, "approve"),
    schema: seenSchema,
  }),
  return: change({
    form: "issue-return",
    part: "review",
    run: (s, id, { reason }) => decideInvestigation(s, id, "return", reason),
    schema: returnSchema,
  }),
  waive: change({
    form: "issue-waive",
    part: "review",
    run: (s, id, { reason }) => decideInvestigation(s, id, "waiver", reason),
    schema: waiveSchema,
  }),
  "action-new": change({
    form: "issue-action",
    run: (s, id, { description, due, owner, title }) =>
      createAction(s, id, {
        description,
        due_date: due,
        owner_user_id: owner,
        title,
      }),
    schema: newActionSchema,
  }),
  "action-edit": change({
    check: mustBeOpen,
    form: "issue-action",
    part: "action",
    run: (s, id, { action, description, due, owner, title }) =>
      updateAction(s, id, action, {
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
    run: async (s, id, { action, note, next }) => {
      await updateAction(s, id, action, { progress_note: note });
      if (next !== "done") return;
      try {
        await changeActionStatus(s, id, action, "done");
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
    part: "action",
    run: (s, id, { action, status }) =>
      changeActionStatus(s, id, action, status),
    schema: actionStatusSchema,
  }),
};

export type ChangeName = keyof typeof CHANGES;

export function isChange(name: string): name is ChangeName {
  return Object.hasOwn(CHANGES, name);
}

function isStale(
  issue: CaseDetail,
  part: Part,
  input: { action?: string; seen?: string }
): boolean {
  return seenPrint(issue, part, input.action) !== input.seen;
}

/** Make one change to an issue, unless its part changed since the person saw it. */
export async function changeIssue(
  accessToken: string,
  slug: string,
  target: { change: ChangeName; id: string; programme: string },
  input: unknown
): Promise<ActionResult> {
  const { check, part, run } = CHANGES[target.change] as Change;
  try {
    const orgId = await organisationId(accessToken, slug);
    if (!(orgId && programmeAt(target.programme)))
      return { kind: "failed", message: GONE };
    const scope = {
      accessToken,
      organisationId: orgId,
      programme: target.programme,
    };
    if (part) {
      const issue = await getCase(scope, target.id);
      if (isStale(issue, part, input as { action?: string; seen?: string })) {
        return { kind: "conflict", message: CHANGED };
      }
      const why = await check?.(scope, issue, input);
      if (why) return { kind: "conflict", message: why };
    }
    await run(scope, target.id, input);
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
      return { kind: "failed", message: "Choose a programme." };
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
      }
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
