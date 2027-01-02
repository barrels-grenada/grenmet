"use client";

import { Button, buttonVariants } from "@barrelsgd/ui/components/ui/button";
import { cn } from "@barrelsgd/ui/lib/utils";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { useActionState, useEffect, useId, useRef, useState } from "react";
import { AuthColumns, AuthHeading } from "@/components/auth-columns";
import { CodeField } from "@/components/code-field";
import {
  errorBoxClass,
  inputClass,
  labelClass,
  primaryButtonClass,
  quietActionClass,
  textLinkClass,
} from "@/components/form-styles";
import { captureClientException } from "@/lib/client-error-monitor";
import { finalDate } from "@/lib/closed-account";
import { mailLinkFor } from "@/lib/mail-links";
import { SIGN_IN_HREF } from "@/lib/sign-in-links";
import { useHydrated } from "@/lib/use-hydrated";
import { useResendCountdown } from "@/lib/use-resend-countdown";
import { restoreAction } from "./actions";
import { Download } from "./download";
import type { RestoreIntent, RestoreState } from "./restore-state";
import {
  CONFIRM_FIELD,
  DELETE_CONFIRMATION,
  INTENT_FIELD,
  NOT_ME_FIELD,
  noAnswer,
  RESTORE_START,
} from "./restore-state";

interface StepProps {
  readonly action: (formData: FormData) => void;
  readonly busy: boolean;
  readonly state: RestoreState;
}

function Intent({ value }: { readonly value: RestoreIntent }) {
  return <input name={INTENT_FIELD} type="hidden" value={value} />;
}

function Problem({ children }: { readonly children: string | null }) {
  return children ? (
    <div className={errorBoxClass} role="alert">
      {children}
    </div>
  ) : null;
}

function EmailStep({ action, busy, state }: StepProps) {
  return (
    <AuthColumns
      after={
        <Link className={textLinkClass} href={SIGN_IN_HREF}>
          Back to sign in
        </Link>
      }
      intro={
        <AuthHeading title="Restore your account">
          Deleted your Barrels account by mistake, or changed your mind? Until
          its final date you can bring it back or download your data.
        </AuthHeading>
      }
    >
      <form action={action} className="space-y-5">
        <Problem>{state.error}</Problem>
        <Intent value="send" />
        <div className="space-y-2">
          <label className={labelClass} htmlFor="email">
            Email address of the account
          </label>
          <input
            autoCapitalize="none"
            autoComplete="username"
            className={inputClass}
            defaultValue={state.email}
            id="email"
            inputMode="email"
            name="email"
            placeholder="jane@example.com"
            required
            spellCheck={false}
            type="email"
          />
        </div>
        <button className={primaryButtonClass} disabled={busy} type="submit">
          Send me a code
        </button>
      </form>
    </AuthColumns>
  );
}

function ResendForm({ action, busy, state }: StepProps) {
  const secondsLeft = useResendCountdown(state.resendAfterSeconds, busy);
  const mailLink = mailLinkFor(state.email);
  // At the authenticator step "a new code" alone could mean the app's.
  const label =
    state.step === "second" ? "Email me a new code" : "Send a new code";
  return (
    <div className="flex flex-col items-center">
      {mailLink ? (
        <a
          className={quietActionClass}
          href={mailLink.href}
          rel="noopener noreferrer"
          target="_blank"
        >
          {mailLink.label}
        </a>
      ) : null}
      <form action={action}>
        <Intent value="send" />
        <button
          className={cn(quietActionClass, "tabular-nums")}
          disabled={busy || secondsLeft > 0}
          type="submit"
        >
          {secondsLeft > 0
            ? `Send a new code in ${secondsLeft} ${secondsLeft === 1 ? "second" : "seconds"}`
            : label}
        </button>
      </form>
    </div>
  );
}

/** The emailed code, then the authenticator's when the account uses one. */
function CodeStep({
  action,
  busy,
  onStartAgain,
  state,
}: StepProps & { readonly onStartAgain: () => void }) {
  const second = state.step === "second";
  return (
    <AuthColumns
      after={
        <button className={textLinkClass} onClick={onStartAgain} type="button">
          Use another email address
        </button>
      }
      intro={
        second ? (
          <AuthHeading title="One more check">
            This account also uses an authenticator app. Enter the code it shows
            now.
          </AuthHeading>
        ) : (
          <AuthHeading title="Check your email">
            If <strong className="text-foreground">{state.email}</strong> has an
            account that can be restored, we sent it a 6-digit code. It works
            for 10 minutes.
          </AuthHeading>
        )
      }
    >
      <form action={action} className="space-y-5">
        <Problem>{state.error}</Problem>
        <Intent value="check" />
        {second ? (
          <CodeField
            allowRecovery
            autoFocus
            id="totp_code"
            key={`second-${state.refused ?? 0}`}
            label="Authenticator code"
            name="totp_code"
          />
        ) : (
          <CodeField
            autoFocus
            id="code"
            key={`first-${state.refused ?? 0}`}
            label="6-digit code"
            name="code"
          />
        )}
        <button className={primaryButtonClass} disabled={busy} type="submit">
          Continue
        </button>
      </form>
      <ResendForm action={action} busy={busy} state={state} />
    </AuthColumns>
  );
}

function DeleteNow({ action, busy, state }: StepProps) {
  const [typed, setTyped] = useState("");
  const confirmId = useId();
  const hintId = useId();
  return (
    <details className="group">
      <summary className={cn(textLinkClass, "cursor-pointer underline")}>
        Delete it now instead
      </summary>
      <form action={action} className="mt-3 space-y-4">
        <Intent value="wipe" />
        <div className="space-y-2">
          <label className={labelClass} htmlFor={confirmId}>
            Type {DELETE_CONFIRMATION} to confirm
          </label>
          <input
            aria-describedby={hintId}
            autoCapitalize="characters"
            autoComplete="off"
            className={inputClass}
            id={confirmId}
            name={CONFIRM_FIELD}
            onChange={(event) => setTyped(event.target.value)}
            spellCheck={false}
            value={typed}
          />
          <p className="text-muted-foreground text-body" id={hintId}>
            This removes the details of{" "}
            <span className="wrap-anywhere">{state.email}</span> today. Nobody
            can bring them back after that, and neither can we.
          </p>
        </div>
        <Button
          className="min-h-13 w-full rounded-xl"
          disabled={busy || typed.trim() !== DELETE_CONFIRMATION}
          type="submit"
          variant="destructive"
        >
          Delete my account now
        </Button>
      </form>
    </details>
  );
}

function ChooseStep(props: StepProps) {
  const { action, busy, state } = props;
  const [notMe, setNotMe] = useState(false);
  const notMeId = useId();
  const notMeHintId = useId();
  return (
    <AuthColumns
      after={<DeleteNow {...props} />}
      intro={
        <AuthHeading title="Bring your account back?">
          Your details are still here.
          {state.restorableUntil
            ? ` You can restore the account or download your data until ${finalDate(state.restorableUntil)}. After that they are deleted for good.`
            : null}
        </AuthHeading>
      }
    >
      <form action={action} className="space-y-5">
        <Problem>{state.error}</Problem>
        <Intent value="restore" />
        <input name={NOT_ME_FIELD} type="hidden" value={notMe ? "on" : ""} />
        <p className="text-muted-foreground text-body">
          Your profile, bookings, tickets and settings come back. Access that
          somebody else gave you, such as a staff role, does not: ask them to
          give it again.
        </p>
        <div className="border-border flex items-start gap-3 rounded-xl border p-4">
          <input
            aria-describedby={notMeHintId}
            checked={notMe}
            className="accent-primary mt-0.5 size-5 shrink-0"
            id={notMeId}
            onChange={(event) => setNotMe(event.target.checked)}
            type="checkbox"
          />
          <div className="space-y-1">
            <label className={labelClass} htmlFor={notMeId}>
              I did not delete it. Somebody else did
            </label>
            <p className="text-muted-foreground text-body" id={notMeHintId}>
              We then also remove the password, passkeys, Google sign-in and
              verified phone number. To sign in you need a code sent to this
              email address, and your authenticator app if the account uses one.
            </p>
          </div>
        </div>
        <button className={primaryButtonClass} disabled={busy} type="submit">
          Restore my account
        </button>
      </form>
      {state.restorableUntil ? (
        <Download
          busy={busy}
          closing={{
            email: state.email,
            restorableUntil: state.restorableUntil,
          }}
        />
      ) : null}
    </AuthColumns>
  );
}

function EndStep({ state }: { readonly state: RestoreState }) {
  const restored = state.step === "restored";
  return (
    <AuthColumns
      intro={
        restored ? (
          <AuthHeading title="Your account is open again">
            We sent an email to{" "}
            <span className="wrap-anywhere">{state.email}</span> to confirm it.
            You were not signed in anywhere, so sign in to go on.
          </AuthHeading>
        ) : (
          <AuthHeading title="Your account is deleted">
            Your details are gone, and nobody can bring them back. You can make
            a new account with the same email address at any time.
          </AuthHeading>
        )
      }
    >
      {restored ? (
        <Link className={primaryButtonClass} href={SIGN_IN_HREF}>
          Sign in
        </Link>
      ) : (
        <a
          className={cn(
            buttonVariants({ variant: "outline" }),
            "min-h-13 w-full rounded-xl"
          )}
          href="https://barrels.gd"
        >
          Go to Barrels
        </a>
      )}
    </AuthColumns>
  );
}

/** The answer can get lost on the way: the page stays, and says what is not known. */
async function restoreOrSayUnknown(
  previous: RestoreState,
  formData: FormData
): Promise<RestoreState> {
  try {
    return await restoreAction(previous, formData);
  } catch (error) {
    unstable_rethrow(error);
    captureClientException(error, { tags: { area: "auth-restore" } });
    return { ...previous, error: noAnswer(formData.get(INTENT_FIELD)) };
  }
}

/** One question on the screen at a time: which account, is it yours, what now. */
export function RestoreForm() {
  // A new key starts again with an empty form.
  const [round, setRound] = useState(0);
  return (
    <RestoreSteps
      key={round}
      onStartAgain={() => setRound((value) => value + 1)}
    />
  );
}

function RestoreSteps({ onStartAgain }: { readonly onStartAgain: () => void }) {
  const [state, action, pending] = useActionState(
    restoreOrSayUnknown,
    RESTORE_START
  );
  const hydrated = useHydrated();
  const topRef = useRef<HTMLDivElement>(null);
  const firstStep = useRef(state.step);
  const props = { action, busy: pending || !hydrated, state };

  // A step without a field of its own to focus: move there, so that a screen reader
  // reads the new question.
  useEffect(() => {
    if (state.step === firstStep.current) return;
    firstStep.current = state.step;
    if (state.step !== "code" && state.step !== "second") {
      topRef.current?.focus();
    }
  }, [state.step]);

  return (
    <div className="outline-none" ref={topRef} tabIndex={-1}>
      <noscript>
        <p className={cn(errorBoxClass, "mb-5")}>
          Restoring or deleting an account here needs JavaScript. Turn it on for
          this site, or open this page in another browser.
        </p>
      </noscript>
      {state.step === "email" ? <EmailStep {...props} /> : null}
      {state.step === "code" || state.step === "second" ? (
        <CodeStep {...props} onStartAgain={onStartAgain} />
      ) : null}
      {state.step === "choose" ? <ChooseStep {...props} /> : null}
      {state.step === "restored" || state.step === "wiped" ? (
        <EndStep state={state} />
      ) : null}
    </div>
  );
}
