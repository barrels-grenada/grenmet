"use client";

import type {
  CapAlertPublic,
  CapValidationResult,
} from "@barrelsgd/api-client";
import {
  capApproveAlert,
  capCancelAlert,
  capEmergencyPublishAlert,
  capExpireAlert,
  capIssueAlertUpdate,
  capPublishAlert,
  capRecordAlertReview,
  capSubmitAlert,
  capValidateAlert,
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
import { useId, useState } from "react";
import { DeskErrorNotice } from "@/components/desk/error-notice";
import { can, canAny, isEditable } from "@/lib/desk/allowed-actions";
import type { DeskError } from "@/lib/desk/errors";
import { describeDeskError } from "@/lib/desk/errors";
import type { DeskPermissions } from "@/lib/desk/permissions";

type Action =
  | "approve"
  | "cancel"
  | "changes_requested"
  | "emergency"
  | "expire"
  | "publish"
  | "reviewed"
  | "submit"
  | "update";

type Dialog = "cancel" | "emergency" | "expire" | "publish" | null;

const STATE_TEXT: Record<string, string> = {
  DRAFT:
    "Draft. Validate it, then request review. Publishing needs an approval. You may give it yourself while the approval policy allows; a colleague then reviews it afterwards.",
  SUBMITTED:
    "Awaiting approval. You may approve it yourself while the approval policy allows; a colleague then marks it reviewed.",
  APPROVED:
    "Approved. Publishing issues this alert to the public and every distribution channel.",
};

type ActionResult =
  | { redirect: string }
  | { message: string; formatProblem?: string | null | undefined };

interface ActionContext {
  alertId: string;
  importConfirmed: boolean;
  reason: string;
}

async function publishAction(
  action: "emergency" | "publish",
  { alertId, importConfirmed, reason }: ActionContext
): Promise<ActionResult> {
  const path = { alert_id: alertId };
  const published =
    action === "emergency"
      ? await capEmergencyPublishAlert({
          path,
          body: { confirm_imported: importConfirmed, reason },
        }).unwrap()
      : await capPublishAlert({
          path,
          body: {
            note: reason || null,
            confirm_imported: importConfirmed,
          },
        }).unwrap();
  return {
    formatProblem: published.snapshot.schema_mismatch ?? null,
    message:
      action === "emergency"
        ? "Published without approval. The reason is in the audit history."
        : "Published.",
  };
}

const SIMPLE_ACTIONS = {
  approve: {
    call: capApproveAlert,
    message: "Approved.",
  },
  cancel: {
    call: capCancelAlert,
    message:
      "Cancelled. A public CAP Cancel message was issued for this alert.",
  },
  expire: {
    call: capExpireAlert,
    message: "Marked expired. No public message was sent.",
  },
  submit: { call: capSubmitAlert, message: "Review requested." },
} as const;

/** Calls the API for one lifecycle action and says what happened. */
async function performAction(
  action: Action,
  context: ActionContext
): Promise<ActionResult> {
  const path = { alert_id: context.alertId };
  const note = context.reason || null;
  if (action === "update") {
    const draft = await capIssueAlertUpdate({ path }).unwrap();
    return { redirect: `/desk/alerts/${draft.id}/edit` };
  }
  if (action === "emergency" || action === "publish") {
    return publishAction(action, context);
  }
  if (action === "reviewed" || action === "changes_requested") {
    await capRecordAlertReview({
      path,
      body: { note, outcome: action },
    }).unwrap();
    return { message: "Review recorded in the audit history." };
  }
  const simple = SIMPLE_ACTIONS[action];
  await simple.call({ path, body: { note } }).unwrap();
  return { message: simple.message };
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

function ImportedNotice({
  alert,
  confirmed,
  onConfirmedChange,
  showConfirm,
}: {
  readonly alert: CapAlertPublic;
  readonly confirmed: boolean;
  readonly onConfirmedChange: (value: boolean) => void;
  readonly showConfirm: boolean;
}) {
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
      {showConfirm ? (
        <label className="text-body-sm flex items-start gap-2">
          <input
            checked={confirmed}
            onChange={(event) => onConfirmedChange(event.target.checked)}
            type="checkbox"
          />
          I have checked this imported alert against its source and it is right
          to publish it as ours.
        </label>
      ) : null}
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

function ValidationSummary({
  result,
}: {
  readonly result: CapValidationResult;
}) {
  return (
    <div className="text-body-sm space-y-1" role="status">
      <p className="font-semibold">
        {result.is_valid ? "Validation passed." : "Validation failed."}
      </p>
      <ul className="list-disc pl-5">
        {[...new Set(result.errors ?? [])].map((text) => (
          <li className="text-destructive" key={`e-${text}`}>
            Error: {text}
          </li>
        ))}
        {[...new Set(result.warnings ?? [])].map((text) => (
          <li key={`w-${text}`}>Warning: {text}</li>
        ))}
      </ul>
    </div>
  );
}

function WithdrawSection({
  alert,
  busy,
  id,
  note,
  onNote,
  onRun,
  permissions,
  reason,
  setDialog,
  updatable,
}: {
  readonly alert: CapAlertPublic;
  readonly busy: boolean;
  readonly id: string;
  readonly note: string;
  readonly onNote: (value: string) => void;
  readonly onRun: (action: Action) => void;
  readonly permissions: DeskPermissions;
  readonly reason: string;
  readonly setDialog: (dialog: Dialog) => void;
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
                onChange={(event) => onNote(event.target.value)}
                value={note}
              />
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {permissions.cancel && can(alert, "cancel") ? (
              <Button
                disabled={!reason}
                onClick={() => setDialog("cancel")}
                type="button"
                variant="destructive"
              >
                Cancel alert
              </Button>
            ) : null}
            {permissions.expire && can(alert, "expire") ? (
              <Button
                onClick={() => setDialog("expire")}
                type="button"
                variant="outline"
              >
                Mark expired
              </Button>
            ) : null}
          </div>
          <p className="text-body-sm text-muted-foreground">
            Cancel issues a public CAP Cancel message retracting this alert.
            Mark expired lets it lapse without any new public message.
          </p>
        </>
      ) : null}
    </fieldset>
  );
}

function ReviewButtons({
  alert,
  awaitingReview,
  emergencyOffered,
  importOk,
  isAuthor,
  onRun,
  permissions,
  ready,
  reason,
  setDialog,
}: {
  readonly alert: CapAlertPublic;
  readonly awaitingReview: boolean;
  readonly emergencyOffered: boolean;
  readonly importOk: boolean;
  readonly isAuthor: boolean;
  readonly onRun: (action: Action) => void;
  readonly permissions: DeskPermissions;
  readonly ready: boolean;
  readonly reason: string;
  readonly setDialog: (dialog: Dialog) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {can(alert, "submit") && permissions.submit ? (
        <Button
          disabled={!ready}
          onClick={() => onRun("submit")}
          type="button"
          variant="outline"
        >
          Request review
        </Button>
      ) : null}
      {can(alert, "approve") && permissions.approve ? (
        <Button
          disabled={!ready}
          onClick={() => onRun("approve")}
          type="button"
          variant="outline"
        >
          Approve
        </Button>
      ) : null}
      {permissions.review &&
      !isAuthor &&
      awaitingReview &&
      !alert.review_pending ? (
        <>
          <Button
            onClick={() => onRun("reviewed")}
            type="button"
            variant="ghost"
          >
            Mark reviewed
          </Button>
          <Button
            disabled={!reason}
            onClick={() => onRun("changes_requested")}
            type="button"
            variant="ghost"
          >
            Request changes
          </Button>
        </>
      ) : null}
      {permissions.publish ? (
        <Button
          disabled={!(ready && importOk && can(alert, "publish"))}
          onClick={() => setDialog("publish")}
          type="button"
        >
          Publish
        </Button>
      ) : null}
      {emergencyOffered ? (
        <Button
          disabled={!(ready && importOk && reason)}
          onClick={() => setDialog("emergency")}
          type="button"
          variant="destructive"
        >
          Emergency publish
        </Button>
      ) : null}
    </div>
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

/** The creator and everyone who saved an edit: the server treats them all as authors. */
function isAuthorOf(alert: CapAlertPublic, userId: string): boolean {
  return (
    alert.created_by_user_id === userId ||
    (alert.author_user_ids ?? []).includes(userId)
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
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [dialog, setDialog] = useState<Dialog>(null);
  const [error, setError] = useState<DeskError | null>(null);
  const [message, setMessage] = useState("");
  const [formatProblem, setFormatProblem] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const [importConfirmed, setImportConfirmed] = useState(false);
  const [validation, setValidation] = useState<{
    result: CapValidationResult;
    version: string;
  } | null>(null);

  const version = `${alert.id}:${alert.updated_at}:${alert.lifecycle_state}`;
  const valid =
    validation?.version === version && validation.result.is_valid === true;
  const ready = valid && checked;
  const imported = Boolean(alert.import_source);
  const importOk = !imported || importConfirmed;
  const isAuthor = isAuthorOf(alert, userId);
  const reason = note.trim();

  async function validate() {
    setBusy(true);
    setError(null);
    try {
      const result = await capValidateAlert({
        path: { alert_id: alert.id },
      }).unwrap();
      setValidation({ result, version });
      setChecked(false);
    } catch (caught) {
      setError(describeDeskError(caught));
    } finally {
      setBusy(false);
    }
  }

  async function run(action: Action) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setMessage("");
    setDialog(null);
    try {
      const result = await performAction(action, {
        alertId: alert.id,
        importConfirmed,
        reason,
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
      setChecked(false);
      setValidation(null);
      router.refresh();
    } catch (caught) {
      setError(describeDeskError(caught));
      setValidation(null);
      setChecked(false);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  const { inReview, awaitingReview, withdrawable, emergencyOffered } =
    stageFlags(alert, permissions);
  const updatable = canIssueUpdate(alert, permissions);

  return (
    <div className="space-y-4">
      {formatProblem ? <FormatProblemNotice problem={formatProblem} /> : null}
      {message ? (
        <p
          className="bg-muted text-body-sm rounded-lg border p-3"
          role="status"
        >
          {message}
        </p>
      ) : null}
      <DeskErrorNotice error={error} />

      <SelfApprovalReview
        alert={alert}
        busy={busy}
        canReview={permissions.review && !isAuthor}
        onRun={run}
      />

      {imported && (inReview || withdrawable) ? (
        <ImportedNotice
          alert={alert}
          confirmed={importConfirmed}
          onConfirmedChange={setImportConfirmed}
          showConfirm={inReview}
        />
      ) : null}

      {inReview ? (
        <fieldset className="space-y-4 rounded-lg border p-4" disabled={busy}>
          <legend className="px-1 font-semibold">Review and publish</legend>
          <p className="text-body-sm text-muted-foreground">
            {STATE_TEXT[alert.lifecycle_state]}
          </p>
          <div className="flex flex-wrap gap-2">
            {permissions.edit && isEditable(alert) ? (
              <Button asChild variant="outline">
                <Link href={`/desk/alerts/${alert.id}/edit` as Route}>
                  Edit draft
                </Link>
              </Button>
            ) : null}
            <Button onClick={validate} type="button" variant="outline">
              Validate
            </Button>
          </div>
          {validation?.version === version ? (
            <ValidationSummary result={validation.result} />
          ) : null}
          <label className="text-body-sm flex items-start gap-2">
            <input
              checked={ready}
              disabled={!valid}
              onChange={(event) => setChecked(event.target.checked)}
              type="checkbox"
            />
            I have reviewed this saved alert and its validation results.
          </label>
          <div className="space-y-2">
            <Label htmlFor={`${id}-note`}>
              Note (needed for a change request or emergency publish)
            </Label>
            <Textarea
              id={`${id}-note`}
              maxLength={2000}
              onChange={(event) => setNote(event.target.value)}
              value={note}
            />
          </div>
          <ReviewButtons
            alert={alert}
            awaitingReview={awaitingReview}
            emergencyOffered={emergencyOffered}
            importOk={importOk}
            isAuthor={isAuthor}
            onRun={run}
            permissions={permissions}
            ready={ready}
            reason={reason}
            setDialog={setDialog}
          />
          {emergencyOffered ? (
            <p className="text-body-sm text-muted-foreground">
              Emergency publish skips approval. Write the reason in the note; it
              is recorded in the audit history and the duty supervisor sees it.
            </p>
          ) : null}
        </fieldset>
      ) : null}

      {withdrawable || updatable ? (
        <WithdrawSection
          alert={alert}
          busy={busy}
          id={id}
          note={note}
          onNote={setNote}
          onRun={run}
          permissions={permissions}
          reason={reason}
          setDialog={setDialog}
          updatable={updatable}
        />
      ) : null}

      <Confirm
        action="Publish now"
        description="This issues the alert to the public and every distribution channel."
        onConfirm={() => run("publish")}
        onOpenChange={(open) => setDialog(open ? "publish" : null)}
        open={dialog === "publish"}
        title="Publish this alert?"
      />
      <Confirm
        action="Confirm emergency publish"
        description="This issues the alert to the public without any approval. Your reason is recorded in the audit history."
        onConfirm={() => run("emergency")}
        onOpenChange={(open) => setDialog(open ? "emergency" : null)}
        open={dialog === "emergency"}
        title="Emergency publish without approval?"
      />
      <Confirm
        action="Confirm cancellation"
        description="This issues a public CAP Cancel message retracting the published alert. It cannot be undone."
        onConfirm={() => run("cancel")}
        onOpenChange={(open) => setDialog(open ? "cancel" : null)}
        open={dialog === "cancel"}
        title="Cancel this alert?"
      />
      <Confirm
        action="Confirm: mark expired"
        description="The alert leaves the public active list at once. No public CAP message is sent."
        onConfirm={() => run("expire")}
        onOpenChange={(open) => setDialog(open ? "expire" : null)}
        open={dialog === "expire"}
        title="Mark this alert expired?"
      />
    </div>
  );
}

function Confirm({
  action,
  description,
  onConfirm,
  onOpenChange,
  open,
  title,
}: {
  action: string;
  description: string;
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  title: string;
}) {
  return (
    <AlertDialog onOpenChange={onOpenChange} open={open}>
      <AlertDialogContent>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel>Go back</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{action}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
