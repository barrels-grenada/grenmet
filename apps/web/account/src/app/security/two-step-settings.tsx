"use client";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@barrelsgd/ui/components/ui/dialog";
import type { ReactNode } from "react";
import { useState } from "react";
import { CodeField } from "@/components/code-field";
import { useConfirmGate } from "@/components/confirm-gate";
import {
  errorBoxClass,
  inputClass,
  labelClass,
  primaryButtonClass,
} from "@/components/form-styles";
import { usePageAccount } from "@/components/page-account";
import { SettingsRow, StatusBadge } from "@/components/settings-rows";
import { reportError } from "@/lib/report-error";
import type { GuardedResult } from "@/lib/security-types";
import {
  activateMfa,
  beginMfa,
  disableMfa,
  disableMfaWithRecoveryCode,
  replaceRecoveryCodes,
  sendDisableCodeAction,
} from "./actions";
import { QrCode } from "./qr-code";
import { RecoveryCodes } from "./recovery-codes";

const outlineButton =
  "rounded-lg border border-border px-3 py-1.5 font-medium text-foreground text-sm transition hover:bg-muted disabled:opacity-50";
const dangerButton =
  "rounded-lg border border-destructive/30 px-3 py-1.5 font-medium text-destructive text-sm transition hover:bg-destructive/10 disabled:opacity-50";

function readForm(form: HTMLFormElement, key: string): string {
  return String(new FormData(form).get(key) ?? "").trim();
}

const LATE_CODES =
  "New recovery codes were made. Your old codes no longer work. Open and save the new ones before you leave or reload this page.";
const OLD_CODES_UNSURE = "Your old codes may no longer work.";

type SetupStep =
  | {
      kind: "scan";
      secret: string;
      uri: string;
      /** A privileged account also confirms with a code emailed to it. */
      emailCodeRequired: boolean;
    }
  | { kind: "done"; codes: string[] };

function SaveCodesWarning() {
  return (
    <p
      className="border-destructive/30 bg-destructive/5 text-foreground rounded-lg border p-3 text-sm"
      role="note"
    >
      <strong className="font-medium">Save these codes offline now.</strong>{" "}
      This is the only time we show them.
    </p>
  );
}

function SetupDialog({
  onEnabled,
  onOpenChange,
  step,
  setStep,
}: {
  onEnabled: (codes: number) => void;
  onOpenChange: (open: boolean) => void;
  setStep: (step: SetupStep) => void;
  step: SetupStep | null;
}) {
  const account = usePageAccount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run(task: () => Promise<void>, failure: string) {
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (error) {
      reportError(error, "auth-two-step");
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      onOpenChange={(open) => {
        // The codes are shown once: only "I've saved my codes" may close them.
        if (!open && step?.kind === "done") return;
        onOpenChange(open);
      }}
      open={step !== null}
    >
      <DialogContent className="sm:max-w-md">
        {step?.kind === "scan" && (
          <form
            className="space-y-5"
            method="post"
            onSubmit={(event) => {
              event.preventDefault();
              const code = readForm(event.currentTarget, "code");
              const emailCode = step.emailCodeRequired
                ? readForm(event.currentTarget, "email_code")
                : undefined;
              // run catches activation errors and shows the message below.
              void run(async () => {
                const result = await activateMfa(code, emailCode, account);
                if (result.status !== "ok") {
                  setError(result.message);
                  return;
                }
                const codes = result.value.recovery_codes;
                onEnabled(codes.length);
                setStep({ kind: "done", codes });
              }, "That code was not accepted. Try the current code from your app. After five wrong codes, set up two-step verification again.");
            }}
          >
            <DialogHeader>
              <DialogTitle>Set up your authenticator</DialogTitle>
              <DialogDescription>
                Scan this with Google Authenticator, Microsoft Authenticator,
                1Password or a similar app, then type the 6-digit code it shows.
              </DialogDescription>
            </DialogHeader>
            <div className="flex justify-center">
              <QrCode value={step.uri} />
            </div>
            <details className="text-muted-foreground text-sm">
              <summary className="cursor-pointer">Can't scan it?</summary>
              <p className="mt-2">Enter this key in your app instead:</p>
              <code className="border-border bg-muted text-foreground mt-1 block rounded-lg border p-3 break-all">
                {step.secret}
              </code>
            </details>
            {error && (
              <div className={errorBoxClass} role="alert">
                {error}
              </div>
            )}
            {step.emailCodeRequired && (
              <>
                <p className="text-muted-foreground text-sm">
                  Because this is a staff account, we also emailed a 6-digit
                  code to your account address. Enter it too.
                </p>
                <CodeField
                  id="setup_email_code"
                  label="Code we emailed you"
                  name="email_code"
                />
              </>
            )}
            <CodeField id="setup_code" label="6-digit code" name="code" />
            <button
              className={primaryButtonClass}
              disabled={busy}
              type="submit"
            >
              {busy ? "Checking…" : "Turn on"}
            </button>
          </form>
        )}

        {step?.kind === "done" && (
          <div className="space-y-5">
            <DialogHeader>
              <DialogTitle>Two-step verification is on</DialogTitle>
              <DialogDescription>
                Save your recovery codes. You can use one if you lose your
                phone.
              </DialogDescription>
            </DialogHeader>
            <SaveCodesWarning />
            <RecoveryCodes codes={step.codes} />
            <button
              className={primaryButtonClass}
              onClick={() => onOpenChange(false)}
              type="button"
            >
              I've saved my codes
            </button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * A confirmation dialog for a change that needs "Confirm it's you" (#3083). It asks
 * nothing itself: when the API wants proof, `gate` (the inline confirm box) shows
 * inside the dialog and the change goes on once it is accepted.
 */
function ConfirmDialog({
  busy = false,
  children,
  description,
  error,
  footer,
  gate,
  locked,
  onConfirm,
  onOpenChange,
  open,
  running,
  submitLabel,
  title,
  destructive = false,
}: {
  /** The form in `children` waits for its answer: the dialog cannot be closed. */
  busy?: boolean;
  children?: ReactNode;
  description: string;
  destructive?: boolean;
  /** The sentence for a failed change; the parent sets it, also after a confirm. */
  error: string;
  /** Shown under the button, e.g. a way out when the usual proof is lost. */
  footer?: ReactNode;
  gate: ReactNode;
  /** The change runs or waits for its confirmation: its button is locked. */
  locked: boolean;
  onConfirm: () => Promise<void>;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  running: boolean;
  submitLabel: string;
  title: string;
}) {
  return (
    <Dialog
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent className="sm:max-w-md" showCloseButton={!busy}>
        {children ?? (
          <div className="space-y-5">
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>{description}</DialogDescription>
            </DialogHeader>
            {/* The box is a form of its own, so it stands beside this one. */}
            {gate}
            <form
              className="space-y-5"
              method="post"
              onSubmit={async (event) => {
                event.preventDefault();
                await onConfirm();
              }}
            >
              {error && (
                <div className={errorBoxClass} role="alert">
                  {error}
                </div>
              )}
              <button
                className={
                  destructive
                    ? "bg-destructive hover:bg-destructive/90 w-full rounded-lg px-5 py-3 text-sm font-medium text-[color:var(--barrels-paper)] transition disabled:opacity-60"
                    : primaryButtonClass
                }
                disabled={locked}
                type="submit"
              >
                {running ? "Working…" : submitLabel}
              </button>
              {footer}
            </form>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * The way out for a lost authenticator: "Confirm it's you" cannot take a recovery
 * code, so this sends the password (or an emailed code, for an account with none)
 * together with a recovery code, which the API checks with its lockouts (#1533).
 */
function LostAuthenticatorForm({
  busy,
  hasPassword,
  onBack,
  onBusy,
  onDone,
}: {
  busy: boolean;
  hasPassword: boolean;
  onBack: () => void;
  onBusy: (busy: boolean) => void;
  onDone: () => void;
}) {
  const account = usePageAccount();
  const [error, setError] = useState("");
  const [codeSent, setCodeSent] = useState(false);

  async function sendCode() {
    setError("");
    try {
      const result = await sendDisableCodeAction(account);
      setCodeSent(result.codeSent);
      if (result.error) setError(result.error);
    } catch (error) {
      reportError(error, "auth-two-step");
      setError("Unable to send a code. Try again.");
    }
  }

  return (
    <form
      className="space-y-5"
      method="post"
      onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        onBusy(true);
        setError("");
        try {
          const result = await disableMfaWithRecoveryCode(
            {
              password: hasPassword ? readForm(form, "password") : undefined,
              emailCode: hasPassword ? undefined : readForm(form, "email_code"),
              recoveryCode: readForm(form, "recovery_code"),
            },
            account
          );
          if (result.status === "ok") onDone();
          else setError(result.message);
        } catch (error) {
          reportError(error, "auth-two-step");
          setError("That did not work. Try again in a moment.");
        } finally {
          onBusy(false);
        }
      }}
    >
      <DialogHeader>
        <DialogTitle>Lost your authenticator?</DialogTitle>
        <DialogDescription>
          {hasPassword
            ? "Enter your password and one of your recovery codes to turn two-step verification off."
            : "We email you a code. Enter it with one of your recovery codes to turn two-step verification off."}
        </DialogDescription>
      </DialogHeader>
      {hasPassword ? (
        <div className="space-y-2">
          <label className={labelClass} htmlFor="lost_password">
            Account password
          </label>
          <input
            autoComplete="current-password"
            className={inputClass}
            id="lost_password"
            maxLength={128}
            name="password"
            required
            type="password"
          />
        </div>
      ) : (
        <div className="space-y-2">
          <label className={labelClass} htmlFor="lost_email_code">
            Emailed code
          </label>
          <input
            autoComplete="one-time-code"
            className={inputClass}
            id="lost_email_code"
            maxLength={16}
            name="email_code"
            required
            type="text"
          />
          <button className={outlineButton} onClick={sendCode} type="button">
            {codeSent ? "Send a new code" : "Email me a code"}
          </button>
        </div>
      )}
      <div className="space-y-2">
        <label className={labelClass} htmlFor="lost_recovery_code">
          Recovery code
        </label>
        <input
          autoComplete="off"
          className={inputClass}
          id="lost_recovery_code"
          maxLength={64}
          minLength={6}
          name="recovery_code"
          required
          type="text"
        />
      </div>
      {error && (
        <div className={errorBoxClass} role="alert">
          {error}
        </div>
      )}
      <button
        className="bg-destructive hover:bg-destructive/90 w-full rounded-lg px-5 py-3 text-sm font-medium text-[color:var(--barrels-paper)] transition disabled:opacity-60"
        disabled={busy}
        type="submit"
      >
        {busy ? "Working…" : "Turn off two-step verification"}
      </button>
      <button
        className={outlineButton}
        disabled={busy}
        onClick={onBack}
        type="button"
      >
        Back
      </button>
    </form>
  );
}

export function TwoStepSettings({
  enabled: initiallyEnabled,
  hasPassword = true,
  recoveryCodesRemaining,
  storageReady = true,
  privileged = false,
}: {
  enabled: boolean;
  /** False for an email-code account: its recovery codes need no password. */
  hasPassword?: boolean;
  recoveryCodesRemaining: number;
  storageReady?: boolean;
  privileged?: boolean;
}) {
  const account = usePageAccount();
  const [enabled, setEnabled] = useState(initiallyEnabled);
  const [remaining, setRemaining] = useState(recoveryCodesRemaining);
  const [setup, setSetup] = useState<SetupStep | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"replace" | "disable" | null>(null);
  const [newCodes, setNewCodes] = useState<string[]>([]);
  const [changeError, setChangeError] = useState("");
  const [codesUnsure, setCodesUnsure] = useState(false);
  const [offUnsure, setOffUnsure] = useState(false);
  // New codes that came after their dialog was closed: shown only when asked for.
  const [lateCodes, setLateCodes] = useState<string[]>([]);
  const [lostApp, setLostApp] = useState(false);
  const [lostBusy, setLostBusy] = useState(false);
  // Two-step is on once it is enabled: "Confirm it's you" then also asks for the app's code.
  const { drop, gate, locked, run, running } = useConfirmGate({
    hasPassword,
    twoStep: enabled,
  });

  /** Open one dialog or close it. A change that waits in the other one ends. */
  function showDialog(next: "replace" | "disable" | null) {
    drop();
    setChangeError("");
    setLostApp(false);
    setNewCodes([]);
    setDialog(next);
  }

  function showLateCodes() {
    showDialog("replace");
    setNewCodes(lateCodes);
    setLateCodes([]);
  }

  function turnedOff() {
    setEnabled(false);
    setOffUnsure(false);
    setRemaining(0);
    showDialog(null);
  }

  /**
   * Run a guarded change; `onOk` runs on success, a failure shows its sentence and
   * then `note`. `late` is true when the dialog was closed before the answer came.
   */
  async function change<T>(
    task: () => Promise<GuardedResult<T>>,
    onOk: (value: T, late: boolean) => void,
    onFailure: () => void,
    note = ""
  ) {
    function fail(message: string) {
      setChangeError(`${message} ${note}`.trim());
      onFailure();
    }
    setChangeError("");
    await run(
      task,
      (result, late) => {
        if (result.status === "ok") onOk(result.value, late);
        // Refused before the API was asked: there is no doubt about the codes.
        else if (result.unchanged) setChangeError(result.message);
        else fail(result.message);
      },
      (error) => {
        reportError(error, "auth-two-step");
        fail("That did not work. Try again in a moment.");
      },
      {
        onLateFailure: (error) => {
          if (error) reportError(error, "auth-two-step");
          onFailure();
        },
      }
    );
  }

  const setupDialog = (
    <SetupDialog
      onEnabled={(codes) => {
        setEnabled(true);
        setRemaining(codes);
        // A new start: what was said about the earlier codes is over.
        setCodesUnsure(false);
        setOffUnsure(false);
        setLateCodes([]);
      }}
      onOpenChange={(open) => {
        if (!open) {
          setSetup(null);
        }
      }}
      setStep={setSetup}
      step={setup}
    />
  );

  if (!enabled) {
    return (
      <>
        <SettingsRow
          action={
            <button
              className={outlineButton}
              disabled={locked || !storageReady}
              onClick={async () => {
                setStartError(null);
                await run(
                  () => beginMfa(account),
                  (result) => {
                    if (result.status === "ok") {
                      setSetup({
                        kind: "scan",
                        secret: result.value.secret,
                        uri: result.value.provisioning_uri,
                        emailCodeRequired:
                          result.value.email_code_required === true,
                      });
                    } else {
                      setStartError(result.message);
                    }
                  },
                  () => {
                    setStartError(
                      "Unable to start authenticator setup. If you have tried several times, wait 30 minutes or try again tomorrow."
                    );
                  }
                );
              }}
              type="button"
            >
              {running ? "Starting…" : "Set up"}
            </button>
          }
          description="Ask for a code from your phone each time you sign in. Administrators should turn this on."
          title="Authenticator app"
        >
          <StatusBadge tone="off">Off</StatusBadge>
          {gate}
          {startError ? (
            <p className="text-destructive text-sm" role="alert">
              {startError}
            </p>
          ) : null}
        </SettingsRow>
        {setupDialog}
      </>
    );
  }

  // What the codes dialog shows instead of its question.
  let codesView: ReactNode;
  if (newCodes.length > 0) {
    codesView = (
      <div className="space-y-5">
        <DialogHeader>
          <DialogTitle>Save your recovery codes</DialogTitle>
          <DialogDescription>You won't see these again.</DialogDescription>
        </DialogHeader>
        <SaveCodesWarning />
        <RecoveryCodes codes={newCodes} />
        <button
          className={primaryButtonClass}
          onClick={() => showDialog(null)}
          type="button"
        >
          I've saved my codes
        </button>
      </div>
    );
  } else if (lateCodes.length > 0) {
    // Reopened before the answer came: offer those codes, never a second set.
    codesView = (
      <div className="space-y-5">
        <DialogHeader>
          <DialogTitle>New recovery codes</DialogTitle>
          <DialogDescription role="status">{LATE_CODES}</DialogDescription>
        </DialogHeader>
        <button
          className={primaryButtonClass}
          disabled={locked}
          onClick={showLateCodes}
          type="button"
        >
          Show new codes
        </button>
      </div>
    );
  }

  return (
    <>
      <SettingsRow
        action={
          <button
            className={dangerButton}
            onClick={() => showDialog("disable")}
            type="button"
          >
            Turn off
          </button>
        }
        description={
          privileged
            ? "Privileged staff tools require a two-step sign-in. Turning this off blocks those tools until you enrol and sign in again."
            : "A code from your phone is required each time you sign in."
        }
        title="Authenticator app"
      >
        <StatusBadge tone="on">On</StatusBadge>
        {offUnsure ? (
          <p className="text-destructive text-sm" role="alert">
            We could not confirm that two-step verification was turned off.
            Reload this page and check.
          </p>
        ) : null}
      </SettingsRow>
      {setupDialog}
      <SettingsRow
        action={
          // Codes that wait to be seen come first: making more would end them.
          lateCodes.length > 0 ? (
            <button
              className={outlineButton}
              disabled={locked}
              onClick={showLateCodes}
              type="button"
            >
              Show new codes
            </button>
          ) : (
            <button
              className={outlineButton}
              onClick={() => showDialog("replace")}
              type="button"
            >
              {remaining > 0 ? "Re-generate" : "Create"}
            </button>
          )
        }
        description={
          remaining > 0
            ? `${remaining} unused ${remaining === 1 ? "code" : "codes"} left. Replacing them cancels the old ones.`
            : "None yet. Create codes so you can sign in if you lose your phone."
        }
        title="Recovery codes"
      >
        {lateCodes.length > 0 ? (
          <p className="text-foreground text-sm" role="status">
            {LATE_CODES}
          </p>
        ) : null}
        {codesUnsure ? (
          <p className="text-destructive text-sm" role="alert">
            We could not confirm your new recovery codes. {OLD_CODES_UNSURE}{" "}
            Create new codes.
          </p>
        ) : null}
      </SettingsRow>

      <ConfirmDialog
        description="Your old recovery codes stop working."
        error={changeError}
        gate={gate}
        locked={locked}
        onConfirm={() =>
          change(
            () => replaceRecoveryCodes(account),
            (result, late) => {
              // Closed meanwhile: never open by itself, the page offers the codes.
              setNewCodes(late ? [] : result.codes);
              setLateCodes(late ? result.codes : []);
              setRemaining(result.codes.length);
              setCodesUnsure(false);
            },
            // The old codes can be gone without new ones to show.
            () => setCodesUnsure(true),
            OLD_CODES_UNSURE
          )
        }
        onOpenChange={(open) => {
          // Shown once: the codes stay until "I've saved my codes".
          if (!open && newCodes.length > 0) return;
          showDialog(open ? "replace" : null);
        }}
        open={dialog === "replace"}
        running={running}
        submitLabel="Create new codes"
        title="New recovery codes"
      >
        {codesView}
      </ConfirmDialog>

      <ConfirmDialog
        busy={lostBusy}
        description={
          hasPassword
            ? "Your account will be protected by your password only, and your recovery codes stop working."
            : "Your account will be protected by your email codes only, and your recovery codes stop working."
        }
        destructive
        error={changeError}
        footer={
          <button
            className="text-muted-foreground w-full text-center text-sm underline"
            onClick={() => {
              drop();
              setLostApp(true);
            }}
            type="button"
          >
            Lost your authenticator?
          </button>
        }
        gate={gate}
        locked={locked}
        onConfirm={() =>
          // Any failure can be a lost answer: only a success clears this.
          change(
            () => disableMfa(account),
            turnedOff,
            () => setOffUnsure(true)
          )
        }
        onOpenChange={(open) => showDialog(open ? "disable" : null)}
        open={dialog === "disable"}
        running={running}
        submitLabel="Turn off two-step verification"
        title="Turn off two-step verification?"
      >
        {lostApp ? (
          <LostAuthenticatorForm
            busy={lostBusy}
            hasPassword={hasPassword}
            onBack={() => setLostApp(false)}
            onBusy={setLostBusy}
            onDone={turnedOff}
          />
        ) : undefined}
      </ConfirmDialog>
    </>
  );
}
