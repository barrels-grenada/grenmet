import type {
  CapAlertPublic,
  CapInfoPublic,
  CapLifecycleState,
} from "@barrelsgd/api-client";
import {
  capApproveAlert,
  capGetAlert,
  capPublishAlert,
  capSubmitAlert,
} from "@barrelsgd/api-client";
import { can } from "@/lib/desk/allowed-actions";
import type { DeskError } from "@/lib/desk/errors";
import { describeDeskError } from "@/lib/desk/errors";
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

function publishBlocked(reason: string): StepChoice {
  return choice("Publish", ["publish"], reason);
}

function draftChoices(all: boolean, permissions: DeskPermissions) {
  if (!permissions.submit) {
    return permissions.publish ? [publishBlocked("Needs approval first")] : [];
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
  const why = colleague ? ` ${COLLEAGUE_MUST_APPROVE}` : "";
  if (permissions.publish) {
    return [publishBlocked(`Needs approval first.${why}`)];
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
    return [publishBlocked("This warning cannot be published now")];
  }
  return mayPublish
    ? [choice("Publish", ["publish"])]
    : [publishBlocked("Publishing a cancellation also needs the cancel right")];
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

export const CHANGED: DeskError = {
  items: [],
  kind: "state",
  status: null,
  title:
    "This warning was changed after you opened it. Read it again before you go on.",
};

/**
 * The same text for the same content: keys sorted, row ids and empty values
 * left out. Every save renews the ids, and the page's own read goes through a
 * schema that reorders keys, so the raw answers never compare equal.
 */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!(value && typeof value === "object")) return value;
  const entries = Object.entries(value)
    .filter(
      ([key, item]) =>
        key !== "id" &&
        item !== null &&
        item !== undefined &&
        !(Array.isArray(item) && item.length === 0)
    )
    .map(([key, item]) => [key, canonical(item)] as const)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return Object.fromEntries(entries);
}

/** What the reader of the page ticked: the message, without its workflow fields. */
function contentOf(alert: CapAlertPublic): string {
  const info: readonly CapInfoPublic[] = alert.info ?? [];
  return JSON.stringify(
    canonical({
      addresses: alert.addresses,
      codes: alert.codes,
      incidents: alert.incidents,
      info,
      msg_type: alert.msg_type,
      note: alert.note,
      references: alert.references,
      restriction: alert.restriction,
      scope: alert.scope,
      sender: alert.sender,
      source: alert.source,
      status: alert.status,
    })
  );
}

/** In an emergency the comparison may not hold the warning back for long. */
const EMERGENCY_READ_MS = 3000;

/**
 * Before an emergency publish: is the saved warning still the one on the page?
 * A read that fails or takes too long answers "unknown", which warns and does
 * not stop the publish.
 */
export async function compareForEmergency(
  alert: CapAlertPublic
): Promise<"changed" | "same" | "unknown"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), EMERGENCY_READ_MS);
  });
  try {
    const read = capGetAlert({ path: { alert_id: alert.id } }).unwrap();
    const saved = await Promise.race([read, tooLong]);
    if (!saved) return "unknown";
    return contentOf(saved) === contentOf(alert) ? "same" : "changed";
  } catch {
    // The page says afterwards that it could not compare.
    return "unknown";
  } finally {
    clearTimeout(timer);
  }
}

/** Why the first step may not start, or null when the page shows the saved warning. */
async function stopBeforeFirst(
  alert: CapAlertPublic,
  steps: readonly PublishStep[]
): Promise<StepFailure | null> {
  try {
    const saved = await capGetAlert({ path: { alert_id: alert.id } }).unwrap();
    return contentOf(saved) === contentOf(alert)
      ? null
      : {
          error: CHANGED,
          failedAt: 0,
          ok: false,
          state: saved.lifecycle_state,
          steps,
        };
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

/**
 * Takes the steps in order and stops at the first that fails. Before the first
 * step, and again after submit and approve, it compares the saved warning with
 * the one on the page, so a colleague's edit stops it. An edit after that sends
 * the warning back to Draft, where the API refuses the rest. An edit between the
 * last comparison and the call is only for the API to catch.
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
  const shown = contentOf(alert);
  let formatProblem: string | null = null;

  onStep(0);
  const stopped = await stopBeforeFirst(alert, steps);
  if (stopped) return stopped;

  for (const [index, step] of steps.entries()) {
    onStep(index);
    const stepNote = index === 0 ? note : null;
    try {
      if (step === "publish") {
        const published = await capPublishAlert({
          body: { confirm_imported: importConfirmed, note: stepNote },
          path,
        }).unwrap();
        formatProblem = published.snapshot.schema_mismatch ?? null;
        continue;
      }
      const call = step === "submit" ? capSubmitAlert : capApproveAlert;
      const saved = await call({ body: { note: stepNote }, path }).unwrap();
      if (index + 1 < steps.length && contentOf(saved) !== shown) {
        return {
          error: CHANGED,
          failedAt: index + 1,
          ok: false,
          state: saved.lifecycle_state,
          steps,
        };
      }
    } catch (caught) {
      const state = await readState(alert.id);
      const error = describeDeskError(caught);
      return {
        // The state was just read back, so the notice does not call it unknown.
        error:
          state && error.kind === "unavailable"
            ? { ...error, title: NO_ANSWER }
            : error,
        failedAt: index,
        ok: false,
        state,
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
