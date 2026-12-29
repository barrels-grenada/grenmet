"use client";

import { SIGN_IN_OPEN_EVENT } from "@barrelsgd/admin-kit/lib/session-lock";
import type { CapAlertPublic } from "@barrelsgd/api-client";
import {
  capCancelAlert,
  capEmergencyPublishAlert,
  capExpireAlert,
  capIssueAlertUpdate,
  capRecordAlertReview,
} from "@barrelsgd/api-client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@barrelsgd/ui/components/ui/alert-dialog";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { MouseEvent, ReactNode } from "react";
import { useId, useLayoutEffect, useRef, useState, useTransition } from "react";
import type { AlertCheck } from "@/components/desk/alert-check";
import { AlertCheckResult, useAlertCheck } from "@/components/desk/alert-check";
import { DeskErrorNotice } from "@/components/desk/error-notice";
import type { FinalFocus } from "@/components/desk/publish-dialog";
import {
  CONTENT,
  EmergencyDialog,
  Fact,
  goesPublic,
  isPractice,
  StepDialog,
} from "@/components/desk/publish-dialog";
import { can, canAny, isEditable } from "@/lib/desk/allowed-actions";
import { checkWords, gapNotice } from "@/lib/desk/check-words";
import type { DeskError } from "@/lib/desk/errors";
import { CHANGED, describeDeskError, mustKeepPage } from "@/lib/desk/errors";
import type { DeskPermissions } from "@/lib/desk/permissions";
import type { StepChoice, StepFailure } from "@/lib/desk/publish-steps";
import {
  compareForEmergency,
  isAuthorOf,
  needsColleague,
  stateSentence,
  stepChoices,
  stepLine,
  takeSteps,
} from "@/lib/desk/publish-steps";

type Action =
  | "cancel"
  | "changes_requested"
  | "emergency"
  | "expire"
  | "reviewed"
  | "update";

type Dialog = "cancel" | "emergency" | "expire" | null;

/** Opens a dialog from the button pressed, so the focus can return to it. */
type OpenDialog = (dialog: Dialog, event: MouseEvent<HTMLElement>) => void;

/**
 * After these the page is not read again: it would be replaced by the other person's,
 * or by the sign-in page, and what was typed here would be gone.
 */
const KEEPS_PAGE: ReadonlySet<DeskError["kind"]> = new Set([
  "account",
  "session",
  "two-step",
]);

const STATE_TEXT: Record<string, string> = {
  DRAFT: "Draft. Nothing has gone out yet.",
  SUBMITTED: "Awaiting approval. Nothing has gone out yet.",
  APPROVED: "Approved. Nothing goes out until it is published.",
};

/** What the page says once every step of a button is done, by its last step. */
const DONE_TEXT = {
  approve: "Approved.",
  publish: "Published.",
  submit: "Review requested.",
} as const;

const EMERGENCY_DONE =
  "Published without approval. The reason is in the audit history.";

type ActionResult =
  | { redirect: string }
  | { message: string; formatProblem?: string | null | undefined };

interface ActionContext {
  alert: CapAlertPublic;
  importConfirmed: boolean;
  reason: string;
}

/**
 * What an emergency publish says of the check: what the public loses until the
 * start of an Update, or that there is no answer to go by. It holds nothing back.
 */
function emergencyNotice({ error, result }: AlertCheck): string | null {
  if (result) return gapNotice(result.warnings ?? []);
  return error
    ? "The check could not run, so its problems are not shown here. An emergency publish does not wait for it."
    : "The check has not answered yet, so its problems are not shown here. An emergency publish does not wait for it.";
}

/** The saved warning is not the one on the page, so nothing was sent. */
class WarningChangedError extends Error {}

async function emergencyPublish({
  alert,
  importConfirmed,
  reason,
}: ActionContext): Promise<ActionResult> {
  const { compared, version } = await compareForEmergency(alert);
  if (compared === "changed") throw new WarningChangedError();
  const published = await capEmergencyPublishAlert({
    path: { alert_id: alert.id },
    body: {
      confirm_imported: importConfirmed,
      expected_content_version: version,
      reason,
    },
  }).unwrap();
  return {
    formatProblem: published.snapshot.schema_mismatch ?? null,
    // With a version the API has compared, also when the desk could not.
    message:
      compared === "same" || version
        ? EMERGENCY_DONE
        : `${EMERGENCY_DONE} The desk could not check whether the warning was changed after you opened it: read what went out.`,
  };
}

/** What the desk says about a cancellation: only some of them reach the public. */
function cancelWords(alert: CapAlertPublic) {
  return goesPublic(alert)
    ? {
        description:
          "This issues a public CAP Cancel message with your reason, retracting the published alert. It cannot be undone.",
        done: "Cancelled. A public CAP Cancel message was issued for this alert.",
        help: "Cancel issues a public CAP Cancel message retracting this alert, and your reason goes out with it.",
        term: "Public reason",
      }
    : {
        description:
          "This issues a CAP Cancel message with your reason, retracting the published alert. It does not go to the public. It cannot be undone.",
        done: "Cancelled. A CAP Cancel message was issued for this alert. It does not go to the public.",
        help: "Cancel issues a CAP Cancel message retracting this alert, with your reason. It does not go to the public.",
        term: "Reason",
      };
}

const SIMPLE_ACTIONS = {
  cancel: {
    call: capCancelAlert,
    message: (alert: CapAlertPublic) => cancelWords(alert).done,
  },
  expire: {
    call: capExpireAlert,
    message: () => "Marked expired. No public message was sent.",
  },
} as const;

/** Calls the API for one lifecycle action and says what happened. */
async function performAction(
  action: Action,
  context: ActionContext
): Promise<ActionResult> {
  const path = { alert_id: context.alert.id };
  const note = context.reason || null;
  if (action === "update") {
    const draft = await capIssueAlertUpdate({ path }).unwrap();
    return { redirect: `/desk/alerts/${draft.id}/edit` };
  }
  if (action === "emergency") return emergencyPublish(context);
  if (action === "reviewed" || action === "changes_requested") {
    await capRecordAlertReview({
      path,
      body: { note, outcome: action },
    }).unwrap();
    return { message: "Review recorded in the audit history." };
  }
  const simple = SIMPLE_ACTIONS[action];
  await simple.call({ path, body: { note } }).unwrap();
  return { message: simple.message(context.alert) };
}

function FormatProblemNotice({ problem }: { readonly problem: string }) {
  return (
    <div
      className="border-destructive bg-destructive/10 space-y-1 rounded-lg border-2 p-4"
      role="alert"
    >
      <p className="text-destructive font-semibold">
        Published with a CAP format problem
      </p>
      <p className="text-body-sm">
        The warning went out, but its CAP XML does not follow the official CAP
        1.2 schema: {problem}
      </p>
      <p className="text-body-sm">
        The duty supervisor has been notified. Partners that check the schema
        may reject this message; issue an Update once it is fixed.
      </p>
    </div>
  );
}

function ImportedNotice({ alert }: { readonly alert: CapAlertPublic }) {
  return (
    <div
      className="border-warning bg-warning-soft text-warning-soft-foreground space-y-2 rounded-lg border p-4"
      role="note"
    >
      <p className="font-semibold">
        Imported from another sender ({alert.import_source})
      </p>
      {alert.schema_conformant ? null : (
        <p className="text-body-sm">
          It does not fully follow the CAP 1.2 schema:{" "}
          {alert.schema_error ?? "no details recorded"}.
        </p>
      )}
    </div>
  );
}

/**
 * A self-approved warning went out without waiting for a second person. This
 * says so and, for someone who is not the author and holds the review key,
 * offers the follow-up review (`POST /cap/alerts/{id}/reviews`, `reviewed`).
 */
function SelfApprovalReview({
  alert,
  busy,
  canReview,
  onRun,
}: {
  readonly alert: CapAlertPublic;
  readonly busy: boolean;
  readonly canReview: boolean;
  readonly onRun: (action: Action) => void;
}) {
  if (alert.review_pending) {
    return (
      <div
        className="border-warning bg-warning-soft text-warning-soft-foreground space-y-2 rounded-lg border p-4"
        role="note"
      >
        <p className="font-semibold">Self-approved — review pending</p>
        <p className="text-body-sm">
          The author approved this warning, so it did not wait for a second
          person. A colleague who did not write it should check it and mark it
          reviewed.
        </p>
        {canReview ? (
          <Button
            disabled={busy}
            onClick={() => onRun("reviewed")}
            type="button"
            variant="outline"
          >
            Mark reviewed
          </Button>
        ) : null}
      </div>
    );
  }
  if (alert.self_approved && alert.reviewed_at) {
    return (
      <p className="bg-muted text-body-sm rounded-lg border p-3" role="note">
        Self-approved, then reviewed by a colleague on{" "}
        {new Date(alert.reviewed_at).toLocaleString("en-GB", {
          timeZone: "America/Grenada",
        })}
        .
      </p>
    );
  }
  return null;
}

function WithdrawSection({
  alert,
  busy,
  id,
  onReason,
  onRun,
  permissions,
  onOpen,
  reason,
  updatable,
}: {
  readonly alert: CapAlertPublic;
  readonly busy: boolean;
  readonly id: string;
  readonly onReason: (value: string) => void;
  readonly onRun: (action: Action) => void;
  readonly permissions: DeskPermissions;
  readonly reason: string;
  readonly onOpen: OpenDialog;
  readonly updatable: boolean;
}) {
  return (
    <fieldset className="space-y-4 rounded-lg border p-4" disabled={busy}>
      <legend className="px-1 font-semibold">Change or withdraw</legend>
      {updatable ? (
        <div className="space-y-2">
          <Button
            onClick={() => onRun("update")}
            type="button"
            variant="outline"
          >
            Issue update
          </Button>
          <p className="text-body-sm text-muted-foreground">
            Starts a draft Update with this alert's content. Change what is
            needed (colour, areas, expiry), then approve and publish it; it
            replaces this alert. If an Update is already being prepared, you are
            taken to it.
          </p>
        </div>
      ) : null}
      {permissions.cancel || permissions.expire ? (
        <>
          {permissions.cancel ? (
            <div className="space-y-2">
              <Label htmlFor={`${id}-reason`}>Cancellation reason</Label>
              <Textarea
                id={`${id}-reason`}
                maxLength={2000}
                onChange={(event) => onReason(event.target.value)}
                value={reason}
              />
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {permissions.cancel && can(alert, "cancel") ? (
              <Button
                disabled={!reason.trim()}
                onClick={(event) => onOpen("cancel", event)}
                type="button"
                variant="destructive"
              >
                Cancel alert
              </Button>
            ) : null}
            {permissions.expire && can(alert, "expire") ? (
              <Button
                onClick={(event) => onOpen("expire", event)}
                type="button"
                variant="outline"
              >
                Mark expired
              </Button>
            ) : null}
          </div>
          <p className="text-body-sm text-muted-foreground">
            {cancelWords(alert).help} Mark expired lets it lapse without any new
            public message.
          </p>
        </>
      ) : null}
    </fieldset>
  );
}

/** The steps this person can take, the main one first, each with its reason when off. */
function StepButtons({
  blocked,
  choices,
  onChoose,
}: {
  /** Why nothing can be pressed yet (the check), for buttons without a reason of their own. */
  readonly blocked: string | null;
  readonly choices: readonly StepChoice[];
  readonly onChoose: (
    choice: StepChoice,
    event: MouseEvent<HTMLElement>
  ) => void;
}) {
  const id = useId();
  if (choices.length === 0) return null;
  const why = choices[0]?.blocked ?? blocked;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {choices.map((choice, index) => (
          <Button
            aria-describedby={why ? id : undefined}
            disabled={why !== null}
            key={choice.label}
            onClick={(event) => onChoose(choice, event)}
            type="button"
            variant={index === 0 ? "default" : "outline"}
          >
            {choice.label}
          </Button>
        ))}
      </div>
      {why ? (
        <p className="text-body-sm text-muted-foreground" id={id}>
          {why}
        </p>
      ) : null}
    </div>
  );
}

function NoteField({
  label,
  note,
  onNote,
}: {
  readonly label: string;
  readonly note: string;
  readonly onNote: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Textarea
        id={id}
        maxLength={2000}
        onChange={(event) => onNote(event.target.value)}
        value={note}
      />
    </div>
  );
}

/** A colleague's review: recorded in the audit history, changes no state. */
function ColleagueReview({
  hasNote,
  onRun,
}: {
  readonly hasNote: boolean;
  readonly onRun: (action: Action) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button onClick={() => onRun("reviewed")} type="button" variant="ghost">
        Mark reviewed
      </Button>
      <Button
        aria-describedby={hasNote ? undefined : id}
        disabled={!hasNote}
        onClick={() => onRun("changes_requested")}
        type="button"
        variant="ghost"
      >
        Request changes
      </Button>
      {hasNote ? null : (
        <p className="text-body-sm text-muted-foreground" id={id}>
          Write a note first
        </p>
      )}
    </div>
  );
}

/**
 * Closed and apart from the normal steps, so it is never pressed by habit. It
 * does not wait for the check: in an emergency nothing may hold it back.
 */
function EmergencySection({
  busy,
  onOpen,
  otherWay,
}: {
  readonly busy: boolean;
  readonly onOpen: OpenDialog;
  /** Why this person may not need it: words only, the button always works. */
  readonly otherWay: string;
}) {
  return (
    <details className="border-destructive/50 rounded-lg border p-4">
      <summary className="cursor-pointer font-semibold">Emergency</summary>
      <div className="mt-3 space-y-3">
        <p className="text-body-sm">
          Use this only when a warning must go out now and nobody can approve
          it: it skips the approval, and your reason is kept in the audit
          history.
        </p>
        {otherWay ? (
          <p className="text-body-sm font-semibold">{otherWay}</p>
        ) : null}
        <Button
          disabled={busy}
          onClick={(event) => onOpen("emergency", event)}
          type="button"
          variant="destructive"
        >
          Emergency publish
        </Button>
      </div>
    </details>
  );
}

const OPEN_AGAIN =
  "The desk is open again. The last step was not done: check how the warning stands, then try again.";

/**
 * A step was done before the sign-in was refused: the page still offers that step, and
 * it is not read again by itself (`mustKeepPage`).
 */
function isBehind(failure: StepFailure | null): boolean {
  return (
    failure !== null && mustKeepPage(failure.error) && failure.failedAt > 0
  );
}

/** Why no step can be taken now: the page is behind, or one is still running. */
function waitReason(failure: StepFailure | null, running: boolean) {
  if (isBehind(failure)) return "Load this page again first";
  return running ? "Wait for the current step to finish" : null;
}

/** What to do then, in place of "try again here". */
function behindItems({ items, kind }: DeskError): string[] {
  const how =
    kind === "two-step"
      ? items[0]
      : "Is somebody else signed in? Sign in as yourself in a new tab first.";
  return [
    "The steps before this one were done, so this page is behind.",
    `${how} Then load this page again: it shows where the warning stands and what is left to do.`,
  ];
}

/** Which step failed, where the warning stands now, and why. */
function StepFailureNotice({ failure }: { readonly failure: StepFailure }) {
  const { error, state } = failure;
  return (
    <DeskErrorNotice
      action={
        isBehind(failure) ? (
          <Button onClick={() => window.location.reload()} type="button">
            Load this page again
          </Button>
        ) : null
      }
      error={
        isBehind(failure) ? { ...error, items: behindItems(error) } : error
      }
    >
      {failure.steps.length > 1 ? (
        <p className="font-semibold">
          Stopped at {stepLine(failure.steps, failure.failedAt)}.
        </p>
      ) : null}
      {/* Without a state it says to load the page again: not when it must be kept. */}
      {state === null && mustKeepPage(error) ? null : (
        <p>{stateSentence(state)}</p>
      )}
    </DeskErrorNotice>
  );
}

/** Issue update has no entry in allowed_actions yet, so it stays on the state. */
function canIssueUpdate(
  alert: CapAlertPublic,
  permissions: DeskPermissions
): boolean {
  return (
    alert.lifecycle_state === "PUBLISHED" &&
    (alert.msg_type === "Alert" || alert.msg_type === "Update") &&
    !alert.import_source &&
    Boolean(alert.schema_conformant) &&
    permissions.create
  );
}

/** Which stage of the lifecycle the API offers a step in, for this alert and person. */
function stageFlags(alert: CapAlertPublic, permissions: DeskPermissions) {
  return {
    // The review and publish stage: the API offers a step here.
    inReview: canAny(alert, [
      "submit",
      "approve",
      "publish",
      "emergency_publish",
    ]),
    // A colleague's review is allowed once the alert is submitted or approved.
    awaitingReview: can(alert, "approve") || can(alert, "publish"),
    withdrawable: can(alert, "cancel") || can(alert, "expire"),
    emergencyOffered:
      permissions.emergencyPublish && can(alert, "emergency_publish"),
  };
}

/**
 * What to do instead of an emergency publish. "Normally above" only while that
 * button works for this person.
 */
function insteadOfEmergency(
  alert: CapAlertPublic,
  choices: readonly StepChoice[],
  blocked: string | null
): string {
  const offered = choices.some(
    (choice) => choice.blocked === null && choice.steps.includes("publish")
  );
  const practice = isPractice(alert);
  const words = [practice ? "Not needed for practice." : ""];
  if (offered && blocked === null) {
    words.push("You can publish normally above.");
  } else if (practice && !offered) {
    words.push("Practice can wait for a colleague.");
  }
  return words.filter(Boolean).join(" ");
}

/**
 * Who has to act next, for a warning that waits for a colleague. The desk asks the
 * approvers only about an Actual warning (`notify_review_requested` in the API).
 */
function NextStep({
  alert,
  permissions,
  userId,
}: {
  readonly alert: CapAlertPublic;
  readonly permissions: DeskPermissions;
  readonly userId: string;
}) {
  const draft = alert.lifecycle_state === "DRAFT";
  if (!(draft || alert.lifecycle_state === "SUBMITTED")) return null;
  if (permissions.approve && !needsColleague(alert, userId)) return null;
  if (draft && !permissions.submit) {
    return (
      <p>
        Next: a colleague who can request review sends this warning for
        approval.
      </p>
    );
  }
  if (alert.status === "Actual") {
    return (
      <p>
        {draft
          ? "Next: request review. Then a colleague who can approve opens this warning."
          : "Next: a colleague who can approve opens this warning."}{" "}
        Approvers on duty are asked; if none, all approvers. If nobody answers,
        tell a colleague yourself.
      </p>
    );
  }
  return (
    <p>
      {draft
        ? "Next: request review, then tell a colleague yourself."
        : "Next: tell a colleague yourself."}{" "}
      The desk sends no message for{" "}
      {isPractice(alert) ? "practice" : `status ${alert.status}`}.
    </p>
  );
}

/** The normal road: the check, the steps this person can take, and the note. */
function ReviewSection({
  alert,
  awaitingReview,
  busy,
  check,
  note,
  onChoose,
  onNote,
  onRun,
  permissions,
  userId,
  waitsFor,
}: {
  readonly alert: CapAlertPublic;
  readonly awaitingReview: boolean;
  readonly busy: boolean;
  readonly check: AlertCheck;
  readonly note: string;
  readonly onChoose: (
    choice: StepChoice,
    event: MouseEvent<HTMLElement>
  ) => void;
  readonly onNote: (value: string) => void;
  readonly onRun: (action: Action) => void;
  readonly permissions: DeskPermissions;
  readonly userId: string;
  /** What comes before the next step; null when nothing does. */
  readonly waitsFor: string | null;
}) {
  return (
    <fieldset className="space-y-4 rounded-lg border p-4" disabled={busy}>
      <legend className="px-1 font-semibold">Review and publish</legend>
      <div className="text-body-sm text-muted-foreground space-y-1">
        <p>{STATE_TEXT[alert.lifecycle_state]}</p>
        {alert.lifecycle_state === "DRAFT" &&
        permissions.approve &&
        needsColleague(alert, userId) ? (
          <p>
            You wrote or edited this warning, so a colleague must approve it.
          </p>
        ) : null}
        <NextStep alert={alert} permissions={permissions} userId={userId} />
      </div>
      <AlertCheckResult check={check} />
      <StepButtons
        blocked={waitsFor ?? check.blocked}
        choices={stepChoices(alert, permissions, userId)}
        onChoose={onChoose}
      />
      {permissions.edit && isEditable(alert) ? (
        <Button asChild variant="outline">
          <Link href={`/desk/alerts/${alert.id}/edit` as Route}>
            Edit draft
          </Link>
        </Button>
      ) : null}
      {permissions.review &&
      !isAuthorOf(alert, userId) &&
      awaitingReview &&
      !alert.review_pending ? (
        <>
          <NoteField
            label="Note (needed for a change request)"
            note={note}
            onNote={onNote}
          />
          <ColleagueReview hasNote={note.trim() !== ""} onRun={onRun} />
        </>
      ) : (
        <details>
          <summary className="text-body-sm cursor-pointer">Add a note</summary>
          <div className="mt-2">
            <NoteField
              label="Note for the audit history (optional)"
              note={note}
              onNote={onNote}
            />
          </div>
        </details>
      )}
    </fieldset>
  );
}

export interface AlertActionsProps {
  alert: CapAlertPublic;
  permissions: DeskPermissions;
  userId: string;
}

/**
 * Every lifecycle action on one saved alert. FastAPI decides each transition
 * and permission; this only offers the next sensible step, asks for the reason
 * or confirmation the API requires, and shows the answer. After a change the
 * page reloads the alert from the server.
 */
export function AlertActions({
  alert,
  permissions,
  userId,
}: AlertActionsProps) {
  const router = useRouter();
  const id = useId();
  const [refreshing, startRefresh] = useTransition();
  const [working, setBusy] = useState(false);
  // Three texts that never fill each other: the note stays in the audit history,
  // the reason for a cancellation goes out with the Cancel message.
  const [note, setNote] = useState("");
  const [withdrawReason, setWithdrawReason] = useState("");
  // Written for one text of the warning: asked for again once that is another one.
  const version = alert.content_version ?? alert.updated_at;
  const [emergency, setEmergency] = useState({ reason: "", version });
  const emergencyReason = emergency.version === version ? emergency.reason : "";
  const setEmergencyReason = (reason: string) =>
    setEmergency({ reason, version });
  const [dialog, setDialog] = useState<Dialog>(null);
  const [chosen, setChosen] = useState<StepChoice | null>(null);
  const [error, setError] = useState<DeskError | null>(null);
  const [failure, setFailure] = useState<StepFailure | null>(null);
  // A page that is behind takes no more steps: it is loaded again first.
  const busy = working || isBehind(failure);
  const [message, setMessage] = useState("");
  const [formatProblem, setFormatProblem] = useState<string | null>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  const stage = stageFlags(alert, permissions);
  const check = useAlertCheck(
    alert.id,
    `${alert.id}:${alert.updated_at}:${alert.lifecycle_state}`,
    stage.inReview
  );
  const isAuthor = isAuthorOf(alert, userId);
  const updatable = canIssueUpdate(alert, permissions);

  const { again: checkAgain } = check;
  const signedOut = (error ?? failure?.error)?.kind === "session";
  // Before the page shows that it was locked: an unlock right after that must be heard.
  useLayoutEffect(() => {
    if (!signedOut) return;
    // Unlocked: now the page can say how the warning stands, not that it is locked.
    const opened = () => {
      setError(null);
      setFailure(null);
      setMessage(OPEN_AGAIN);
      checkAgain();
      startRefresh(() => router.refresh());
    };
    window.addEventListener(SIGN_IN_OPEN_EVENT, opened);
    return () => window.removeEventListener(SIGN_IN_OPEN_EVENT, opened);
  }, [checkAgain, router, signedOut]);

  // Back to the button after "Go back"; to the result once a step was started.
  const finalFocus: FinalFocus = () =>
    openerRef.current?.isConnected ? openerRef.current : statusRef.current;

  function start(text: string) {
    openerRef.current = null;
    setBusy(true);
    setDialog(null);
    setChosen(null);
    setError(null);
    setFailure(null);
    setMessage(text);
  }

  const open: OpenDialog = (next, event) => {
    openerRef.current = event.currentTarget;
    setDialog(next);
  };

  function textFor(action: Action): string {
    if (action === "emergency") return emergencyReason.trim();
    if (action === "cancel") return withdrawReason.trim();
    // A cancellation reason that was typed and given up is no part of this record.
    if (action === "expire") return "";
    return note.trim();
  }

  async function run(action: Action, importConfirmed = false) {
    if (busy) return;
    start("Working…");
    try {
      const result = await performAction(action, {
        alert,
        importConfirmed,
        reason: textFor(action),
      });
      if ("redirect" in result) {
        router.push(result.redirect as Route);
        return;
      }
      if (result.formatProblem !== undefined) {
        setFormatProblem(result.formatProblem);
      }
      setMessage(result.message);
      setNote("");
      setWithdrawReason("");
      setEmergencyReason("");
    } catch (caught) {
      setMessage("");
      const problem =
        caught instanceof WarningChangedError
          ? CHANGED
          : describeDeskError(caught);
      setError(problem);
      // The reason was written for the older text.
      if (problem.kind === "changed") setEmergencyReason("");
      if (KEEPS_PAGE.has(problem.kind)) return;
      check.again();
    } finally {
      setBusy(false);
    }
    startRefresh(() => router.refresh());
  }

  async function runSteps(importConfirmed: boolean) {
    if (busy || !chosen) return;
    const { steps } = chosen;
    start("Working…");
    const outcome = await takeSteps({
      alert,
      importConfirmed,
      note: note.trim() || null,
      onStep: (index) => setMessage(`Working on ${stepLine(steps, index)}…`),
      steps,
    });
    if (outcome.ok) {
      setMessage(DONE_TEXT[steps.at(-1) ?? "publish"]);
      setFormatProblem(outcome.formatProblem);
      setNote("");
    } else {
      setMessage("");
      setFailure(outcome);
      // The first step took the note with it.
      if (outcome.failedAt > 0) setNote("");
      if (KEEPS_PAGE.has(outcome.error.kind)) {
        setBusy(false);
        return;
      }
      check.again();
    }
    setBusy(false);
    startRefresh(() => router.refresh());
  }

  return (
    <div className="space-y-4">
      {formatProblem ? <FormatProblemNotice problem={formatProblem} /> : null}
      <div
        className={
          message ? "bg-muted text-body-sm rounded-lg border p-3" : "sr-only"
        }
        ref={statusRef}
        role="status"
        tabIndex={-1}
      >
        {message ? <p>{message}</p> : null}
      </div>
      <DeskErrorNotice error={error} />
      {failure ? <StepFailureNotice failure={failure} /> : null}

      <SelfApprovalReview
        alert={alert}
        busy={busy}
        canReview={permissions.review && !isAuthor}
        onRun={run}
      />

      {alert.import_source && (stage.inReview || stage.withdrawable) ? (
        <ImportedNotice alert={alert} />
      ) : null}

      {stage.inReview ? (
        <ReviewSection
          alert={alert}
          awaitingReview={stage.awaitingReview}
          busy={busy}
          check={check}
          note={note}
          onChoose={(choice, event) => {
            openerRef.current = event.currentTarget;
            setChosen(choice);
          }}
          onNote={setNote}
          onRun={run}
          permissions={permissions}
          userId={userId}
          waitsFor={waitReason(failure, working || refreshing)}
        />
      ) : null}

      {stage.emergencyOffered ? (
        <EmergencySection
          busy={busy}
          onOpen={open}
          otherWay={insteadOfEmergency(
            alert,
            stepChoices(alert, permissions, userId),
            check.blocked
          )}
        />
      ) : null}

      {stage.withdrawable || updatable ? (
        <WithdrawSection
          alert={alert}
          busy={busy}
          id={id}
          onOpen={open}
          onReason={setWithdrawReason}
          onRun={run}
          permissions={permissions}
          reason={withdrawReason}
          updatable={updatable}
        />
      ) : null}

      <StepDialog
        alert={alert}
        finalFocus={finalFocus}
        notes={checkWords(check.result?.warnings ?? [])}
        onClose={() => setChosen(null)}
        onConfirm={runSteps}
        selfApproving={isAuthor}
        steps={chosen?.steps ?? null}
      />
      <EmergencyDialog
        alert={alert}
        finalFocus={finalFocus}
        note={note.trim()}
        notice={emergencyNotice(check)}
        onClose={() => {
          setDialog(null);
          setEmergencyReason("");
        }}
        onConfirm={(importConfirmed) => run("emergency", importConfirmed)}
        onReason={setEmergencyReason}
        open={dialog === "emergency"}
        problems={checkWords(check.result?.errors ?? [])}
        reason={emergencyReason}
      />
      <Confirm
        action="Confirm cancellation"
        description={cancelWords(alert).description}
        finalFocus={finalFocus}
        onConfirm={() => run("cancel")}
        onOpenChange={(next) => setDialog(next ? "cancel" : null)}
        open={dialog === "cancel"}
        title="Cancel this alert?"
      >
        <dl className="text-body-sm">
          <Fact term={cancelWords(alert).term}>{withdrawReason.trim()}</Fact>
        </dl>
      </Confirm>
      <Confirm
        action="Confirm: mark expired"
        description="The alert leaves the public active list at once. No public CAP message is sent."
        finalFocus={finalFocus}
        onConfirm={() => run("expire")}
        onOpenChange={(next) => setDialog(next ? "expire" : null)}
        open={dialog === "expire"}
        title="Mark this alert expired?"
      />
    </div>
  );
}

function Confirm({
  action,
  children,
  description,
  finalFocus,
  onConfirm,
  onOpenChange,
  open,
  title,
}: {
  action: string;
  children?: ReactNode;
  description: string;
  finalFocus: FinalFocus;
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  title: string;
}) {
  return (
    <AlertDialog onOpenChange={onOpenChange} open={open}>
      <AlertDialogContent className={CONTENT} finalFocus={finalFocus}>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
        {children}
        <AlertDialogFooter>
          <AlertDialogCancel>Go back</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{action}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
