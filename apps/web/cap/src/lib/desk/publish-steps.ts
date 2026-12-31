import type { CapAlertPublic, CapLifecycleState } from "@barrelsgd/api-client";
import {
  capApproveAlert,
  capGetAlert,
  capPublishAlert,
  capSubmitAlert,
} from "@barrelsgd/api-client";
import { compareContent } from "@/lib/desk/alert-content";
import { can } from "@/lib/desk/allowed-actions";
import type { DeskError } from "@/lib/desk/errors";
import { CHANGED, describeDeskError, mustKeepPage } from "@/lib/desk/errors";
import type { DeskPermissions } from "@/lib/desk/permissions";

/**
 * The road from a saved warning to the public: submit, approve, publish. The
 * API owns the rules (states, rights, approval policy) and keeps one audit
 * entry per call; this file only decides which button to offer and, for
 * "Approve and publish", makes the existing calls one after the other.
 */
export type PublishStep = "approve" | "publish" | "submit";

const STEPS_FROM: Partial<Record<CapLifecycleState, readonly PublishStep[]>> = {
  APPROVED: ["publish"],
  DRAFT: ["submit", "approve", "publish"],
  SUBMITTED: ["approve", "publish"],
};

/** One button: the steps it takes, or why it cannot be pressed. */
export interface StepChoice {
  readonly blocked: string | null;
  readonly label: string;
  readonly steps: readonly PublishStep[];
}

const COLLEAGUE_MUST_APPROVE =
  "You wrote or edited this warning, so a colleague must approve it.";
const COLLEAGUE_CAN_APPROVE = "A colleague who can approve opens this warning.";

/** The creator and everyone who saved an edit: the server treats them all as authors. */
export function isAuthorOf(alert: CapAlertPublic, userId: string): boolean {
  return (
    alert.created_by_user_id === userId ||
    (alert.author_user_ids ?? []).includes(userId)
  );
}

/** Whether today's policy stops this person from approving. Unknown counts as stopped. */
export function needsColleague(alert: CapAlertPublic, userId: string): boolean {
  return isAuthorOf(alert, userId) && alert.self_approval_allowed !== true;
}

function choice(
  label: string,
  steps: readonly PublishStep[],
  blocked: string | null = null
): StepChoice {
  return { blocked, label, steps };
}

/** The reason says what stops it and what to do about it. */
function publishBlocked(reason: string): StepChoice {
  return choice("Publish", ["publish"], reason);
}

function draftChoices(all: boolean, permissions: DeskPermissions) {
  if (!permissions.submit) {
    return permissions.publish
      ? [
          publishBlocked(
            "Needs approval first. Ask a colleague who can request review to send it."
          ),
        ]
      : [];
  }
  const ask = choice("Request review", ["submit"]);
  return all
    ? [choice("Approve and publish", ["submit", "approve", "publish"]), ask]
    : [ask];
}

function submittedChoices(
  mayApprove: boolean,
  mayPublish: boolean,
  colleague: boolean,
  permissions: DeskPermissions
): StepChoice[] {
  if (mayApprove) {
    return mayPublish
      ? [
          choice("Approve and publish", ["approve", "publish"]),
          choice("Approve only", ["approve"]),
        ]
      : [choice("Approve", ["approve"])];
  }
  if (permissions.publish) {
    const why = colleague ? COLLEAGUE_MUST_APPROVE : COLLEAGUE_CAN_APPROVE;
    return [publishBlocked(`Needs approval first. ${why}`)];
  }
  return permissions.approve
    ? [choice("Approve", ["approve"], COLLEAGUE_MUST_APPROVE)]
    : [];
}

/**
 * The buttons for this person on this warning, the main one first. Only steps
 * they can take are listed; a publisher also sees Publish while it waits for
 * an approval somebody else must give, with the reason.
 */
export function stepChoices(
  alert: CapAlertPublic,
  permissions: DeskPermissions,
  userId: string
): StepChoice[] {
  const colleague = needsColleague(alert, userId);
  const mayApprove = permissions.approve && !colleague;
  // Publishing a Cancel message withdraws a warning, so it needs that right too.
  const mayPublish =
    permissions.publish && (alert.msg_type !== "Cancel" || permissions.cancel);
  const [first] = STEPS_FROM[alert.lifecycle_state] ?? [];
  if (first === "submit") {
    return can(alert, "submit")
      ? draftChoices(mayApprove && mayPublish, permissions)
      : [];
  }
  if (first === "approve") {
    return can(alert, "approve")
      ? submittedChoices(mayApprove, mayPublish, colleague, permissions)
      : [];
  }
  if (first !== "publish" || !permissions.publish) return [];
  if (!can(alert, "publish")) {
    return [
      publishBlocked(
        "This warning cannot be published now. Reload the page to see where it stands."
      ),
    ];
  }
  return mayPublish
    ? [choice("Publish", ["publish"])]
    : [
        publishBlocked(
          "Publishing a cancellation also needs the cancel right. A colleague who has it can publish this."
        ),
      ];
}

export interface StepFailure {
  readonly error: DeskError;
  /** The steps asked for, in order, and which of them (from 0) was not done. */
  readonly failedAt: number;
  readonly ok: false;
  /** What the API says the state is now; null when it could not be read. */
  readonly state: CapLifecycleState | null;
  readonly steps: readonly PublishStep[];
}

export interface StepSuccess {
  /** The CAP format problem of a published document, when there is one. */
  readonly formatProblem: string | null;
  readonly ok: true;
}

const NOT_READ =
  "The saved warning could not be read, so this step was not taken.";

const NO_ANSWER = "The warning service did not answer this step.";

const UNREADABLE: DeskError = {
  items: [],
  kind: "unavailable",
  status: null,
  title: NOT_READ,
};

/** Why the next step may not start after this answer, or null when it may. */
function stopFor(
  alert: CapAlertPublic,
  saved: CapAlertPublic,
  failedAt: number,
  steps: readonly PublishStep[]
): StepFailure | null {
  const compared = compareContent(alert, saved);
  if (compared === "same") return null;
  return {
    error: compared === "changed" ? CHANGED : UNREADABLE,
    failedAt,
    ok: false,
    state: saved.lifecycle_state,
    steps,
  };
}

/** In an emergency the comparison may not hold the warning back for long. */
const EMERGENCY_READ_MS = 3000;

/** The version to send with a step: the API refuses when the saved warning has another. */
function versionOf(alert: CapAlertPublic): string | null {
  return alert.content_version ?? null;
}

/**
 * Before an emergency publish: is the saved warning still the one on the page,
 * and which version goes with the call? A read that fails or takes too long
 * answers "unknown", which does not stop the publish: the version of the page
 * goes with it, and the API compares.
 */
export async function compareForEmergency(alert: CapAlertPublic): Promise<{
  readonly compared: "changed" | "same" | "unknown";
  readonly version: string | null;
}> {
  const unknown = { compared: "unknown", version: versionOf(alert) } as const;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), EMERGENCY_READ_MS);
  });
  try {
    const read = capGetAlert({ path: { alert_id: alert.id } }).unwrap();
    const saved = await Promise.race([read, tooLong]);
    if (!saved) return unknown;
    const compared = compareContent(alert, saved);
    return compared === "unreadable"
      ? unknown
      : { compared, version: versionOf(saved) };
  } catch {
    // The API compares, or the page says afterwards that nobody could.
    return unknown;
  } finally {
    clearTimeout(timer);
  }
}

/** The version to start with, or why the first step may not start. */
async function readBeforeFirst(
  alert: CapAlertPublic,
  steps: readonly PublishStep[]
): Promise<
  | StepFailure
  | {
      readonly ok: true;
      readonly state: CapLifecycleState;
      readonly version: string | null;
    }
> {
  try {
    const saved = await capGetAlert({ path: { alert_id: alert.id } }).unwrap();
    return (
      stopFor(alert, saved, 0, steps) ?? {
        ok: true,
        state: saved.lifecycle_state,
        version: versionOf(saved),
      }
    );
  } catch (caught) {
    const error = describeDeskError(caught);
    return {
      error:
        error.kind === "unavailable" ? { ...error, title: NOT_READ } : error,
      failedAt: 0,
      ok: false,
      state: null,
      steps,
    };
  }
}

async function readState(alertId: string): Promise<CapLifecycleState | null> {
  try {
    const now = await capGetAlert({ path: { alert_id: alertId } }).unwrap();
    return now.lifecycle_state;
  } catch {
    // The failed step is what gets reported; the notice says the state is unknown.
    return null;
  }
}

/** Why a step was not done and where the warning stands; `known` is the last answer. */
async function whyStopped(
  caught: unknown,
  alertId: string,
  known: CapLifecycleState
): Promise<Pick<StepFailure, "error" | "state">> {
  const error = describeDeskError(caught);
  // The read would be refused too, and a step refused for that changed nothing.
  if (mustKeepPage(error)) return { error, state: known };
  const state = await readState(alertId);
  // The state was just read back, so the notice does not call it unknown.
  return state && error.kind === "unavailable"
    ? { error: { ...error, title: NO_ANSWER }, state }
    : { error, state };
}

/**
 * Takes the steps in order and stops at the first that fails. Before the first
 * step, and again after submit and approve, it compares the saved warning with
 * the one on the page, so a colleague's edit stops it. Every call carries the
 * version that was compared, so the API refuses an edit saved after that.
 * The note goes on the first record only.
 */
export async function takeSteps({
  alert,
  importConfirmed,
  note,
  onStep,
  steps,
}: {
  readonly alert: CapAlertPublic;
  readonly importConfirmed: boolean;
  readonly note: string | null;
  readonly onStep: (index: number) => void;
  readonly steps: readonly PublishStep[];
}): Promise<StepFailure | StepSuccess> {
  const path = { alert_id: alert.id };
  let formatProblem: string | null = null;

  onStep(0);
  const start = await readBeforeFirst(alert, steps);
  if (!start.ok) return start;
  let { state: known, version } = start;

  for (const [index, step] of steps.entries()) {
    onStep(index);
    const stepNote = index === 0 ? note : null;
    try {
      if (step === "publish") {
        const published = await capPublishAlert({
          body: {
            confirm_imported: importConfirmed,
            expected_content_version: version,
            note: stepNote,
          },
          path,
        }).unwrap();
        formatProblem = published.snapshot.schema_mismatch ?? null;
        continue;
      }
      const call = step === "submit" ? capSubmitAlert : capApproveAlert;
      const saved = await call({
        body: { expected_content_version: version, note: stepNote },
        path,
      }).unwrap();
      known = saved.lifecycle_state;
      if (index + 1 < steps.length) {
        const changed = stopFor(alert, saved, index + 1, steps);
        if (changed) return changed;
        version = versionOf(saved);
      }
    } catch (caught) {
      return {
        ...(await whyStopped(caught, alert.id, known)),
        failedAt: index,
        ok: false,
        steps,
      };
    }
  }
  return { formatProblem, ok: true };
}

const STEP_NAME: Record<PublishStep, string> = {
  approve: "approve",
  publish: "publish",
  submit: "request review",
};

/** "Step 2 of 3: approve", for the progress line and the failure notice. */
export function stepLine(steps: readonly PublishStep[], index: number): string {
  const step = steps[index];
  const name = step ? STEP_NAME[step] : "";
  return `step ${index + 1} of ${steps.length}: ${name}`;
}

const STATE_SENTENCE: Record<CapLifecycleState, string> = {
  APPROVED: "The warning is approved. It has not been published.",
  CANCELLED: "The warning is cancelled.",
  DRAFT: "The warning is still a draft. It has not been published.",
  EXPIRED: "The warning has ended.",
  PUBLISHED: "The warning is published. Do not publish it again.",
  SUBMITTED: "The warning is awaiting approval. It has not been published.",
};

/** Where the warning stands after a failed step, in a sentence. */
export function stateSentence(state: CapLifecycleState | null): string {
  return state
    ? STATE_SENTENCE[state]
    : "Its state could not be read. Reload the page before you try again.";
}
