"use client";

import { Turnstile } from "@barrelsgd/ui/components/ui/turnstile";
import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  useState,
} from "react";
import { initialEmailCodeState } from "@/app/actions-types";
import { emailCodeAction } from "@/app/code/actions";
import { AgreementLine } from "@/components/agreement-line";
import {
  ASK_WHEN_SIGNED_IN,
  AskWhenSignedInField,
} from "@/components/ask-when-signed-in";
import { AuthColumns, AuthHeading } from "@/components/auth-columns";
import { CodeField } from "@/components/code-field";
import {
  errorBoxClass,
  inputClass,
  labelClass,
  primaryButtonClass,
  quietActionClass,
} from "@/components/form-styles";
import { env } from "@/lib/env";
import { mailLinkFor } from "@/lib/mail-links";
import { useHydrated } from "@/lib/use-hydrated";

interface EmailCodeFormProps {
  /** Under the email step only: the other Barrels apps. */
  readonly after?: ReactNode;
  /** False when the page shows the one agreement line itself, below both buttons. */
  readonly agreement?: boolean;
  /** Ask who is signing in when a session already exists. */
  readonly askWhenSignedIn?: boolean;
  /** Above the button of the email step: what the person should know before they go on. */
  readonly before?: ReactNode;
  /** An address to start with (from the newsletter confirmation page). */
  readonly email?: string;
  /** The app being signed in to; it stays on every step. */
  readonly identity?: ReactNode;
  /** The heading of the email step; each later step has its own. */
  readonly intro?: ReactNode;
  /** An invitation names the address: the email step shows it on the button, with no field. */
  readonly invitedEmail?: string;
  /** The other ways in (Google, a passkey, a password), on the email step only. */
  readonly options?: ReactNode;
  /** Where "Use a password instead" on the code step goes. */
  readonly passwordHref?: Route;
  readonly returnTo: string | null;
  /** Counts the email and the code as steps 1 and 2 of this many. */
  readonly steps?: number;
}

/**
 * Passwordless sign-in and sign-up in one form: one email, then the 6-digit
 * code. The same code signs a returning person in and creates the account on
 * first use, so nothing here (wording, steps, buttons) depends on whether the
 * address already has an account. Submits through onSubmit and waits for
 * hydration, so the email never travels in a URL. The code step submits itself
 * when the sixth digit is in.
 *
 * Each step is a page with one task: once a code is on its way, only the code, the
 * address, a new code and the password are left.
 *
 * "Change" remounts the step, so it starts from an empty form,
 * and focus moves to the email field.
 *
 * Turnstile shows only when the API asks for it (a risk signal it decides, or no
 * Redis there; #3086): the first request goes without it, and when the API asks,
 * the widget appears and each following request carries a fresh single-use
 * token. Without a site key there is no widget and no token.
 */
export function EmailCodeForm(props: EmailCodeFormProps) {
  const [attempt, setAttempt] = useState(0);
  return (
    <EmailCodeStep
      focusEmail={attempt > 0}
      key={attempt}
      onChangeEmail={() => setAttempt((count) => count + 1)}
      {...props}
    />
  );
}

interface EmailCodeStepProps extends EmailCodeFormProps {
  /** True after "Change": move focus to the email field on mount. */
  readonly focusEmail: boolean;
  readonly onChangeEmail: () => void;
}

/** The heading of the steps after the email. */
function SentHeading({ step }: { step: "code" | "mfa" }) {
  return step === "mfa" ? (
    <AuthHeading title="Enter your authenticator code">
      Two-step verification is on for this account. The code is in your
      authenticator app.
    </AuthHeading>
  ) : (
    <AuthHeading title="Enter your code">
      We sent 6 digits to your email. They work for 10 minutes.
    </AuthHeading>
  );
}

function EmailFields({
  email,
  emailRef,
}: {
  email: string;
  emailRef: React.RefObject<HTMLInputElement | null>;
}) {
  return (
    <div className="space-y-2">
      <label className={labelClass} htmlFor="email">
        Email address
      </label>
      <input
        autoCapitalize="none"
        autoComplete="username webauthn"
        className={inputClass}
        defaultValue={email}
        id="email"
        inputMode="email"
        name="email"
        placeholder="jane@example.com"
        ref={emailRef}
        required
        spellCheck={false}
        type="email"
      />
    </div>
  );
}

/** The address the code went to, and the one code this step asks for. */
function SentFields({
  codeRef,
  email,
  onChangeEmail,
  pending,
  refused,
  step,
}: {
  codeRef: React.RefObject<HTMLDivElement | null>;
  email: string;
  onChangeEmail: () => void;
  pending: boolean;
  refused: number;
  step: "code" | "mfa";
}) {
  return (
    <>
      <input name="email" type="hidden" value={email} />
      <p className="border-border bg-muted flex w-fit max-w-full items-center rounded-full border pl-4">
        <span
          className="text-foreground text-body truncate font-medium"
          data-testid="account-chip"
        >
          {email}
        </span>
        <button
          className={`${quietActionClass} shrink-0 pr-4 pl-3`}
          disabled={pending}
          onClick={onChangeEmail}
          type="button"
        >
          Change
          <span className="sr-only"> email address</span>
        </button>
      </p>
      {/* On the authenticator step the email code rides along hidden, so the page
          asks one question at a time. */}
      <div className={step === "mfa" ? "hidden" : "space-y-3"} ref={codeRef}>
        <CodeField
          autoFocus
          id="code"
          key={refused}
          label="Email code"
          name="code"
          submitOnComplete={step === "code"}
        />
        <p className="text-muted-foreground text-body" role="status">
          It goes on by itself after the last digit. If nothing arrives, look in
          spam or junk. The Continue button in the email works too, on this
          device.
        </p>
      </div>
      {step === "mfa" ? (
        <CodeField
          allowRecovery
          autoFocus
          id="totp_code"
          label="Authenticator code"
          name="totp_code"
          submitOnComplete
        />
      ) : null}
    </>
  );
}

/** What to do when the code does not come: quiet links under the one button. */
function CodeActions({
  canResend,
  email,
  notice,
  onResend,
  passwordHref,
  secondsLeft,
}: {
  canResend: boolean;
  email: string;
  notice: string;
  onResend: () => void;
  passwordHref?: Route;
  secondsLeft: number;
}) {
  const mailLink = mailLinkFor(email);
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
      <button
        className={`${quietActionClass} tabular-nums`}
        disabled={!canResend}
        onClick={onResend}
        type="button"
      >
        {secondsLeft > 0
          ? `Send a new code in ${secondsLeft} ${secondsLeft === 1 ? "second" : "seconds"}`
          : "Send a new code"}
      </button>
      {passwordHref ? (
        <Link className={quietActionClass} href={passwordHref}>
          Use a password instead
        </Link>
      ) : null}
      <p
        aria-live="polite"
        className="text-body text-muted-foreground text-center"
        role="status"
      >
        {notice}
      </p>
    </div>
  );
}

/** The one field of the email step, or the address an invitation already names. */
function EmailStep({
  email,
  emailRef,
  invitedEmail,
}: {
  email: string;
  emailRef: React.RefObject<HTMLInputElement | null>;
  invitedEmail?: string;
}) {
  return invitedEmail ? (
    <input name="email" type="hidden" value={invitedEmail} />
  ) : (
    <EmailFields email={email} emailRef={emailRef} />
  );
}

function continueLabel(pending: boolean, invitedEmail?: string): string {
  if (pending) return "Please wait…";
  return invitedEmail ? `Continue as ${invitedEmail}` : "Continue";
}

function EmailCodeStep({
  after,
  agreement = true,
  askWhenSignedIn = false,
  before,
  email,
  focusEmail,
  identity,
  intro,
  invitedEmail,
  onChangeEmail,
  options,
  passwordHref,
  returnTo,
  steps,
}: EmailCodeStepProps) {
  const [state, formAction, pending] = useActionState(
    emailCodeAction,
    email ? { ...initialEmailCodeState, email } : initialEmailCodeState
  );
  const hydrated = useHydrated();
  const sent = state.step !== "email";
  const secondsLeft = useResendCountdown(state.resendAfterSeconds, pending);
  const emailRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLDivElement>(null);
  const resendRequested = useRef(false);
  // Set the moment a request is handed to the action. `pending` only turns true
  // on the next render, so a pasted code that submits itself followed by a
  // quick tap on Continue would otherwise send two requests.
  const inFlight = useRef(false);
  const [notice, setNotice] = useState("");
  // A refused code is no use: the next try starts with an empty, focused field.
  const [refused, setRefused] = useState(0);
  const codeSent = useRef(false);
  const check = useTurnstileCheck(state.needsCheck === true);

  useEffect(() => {
    if (focusEmail) emailRef.current?.focus();
  }, [focusEmail]);

  // A resend has finished: say so politely and move focus to the code field.
  // A refused resend keeps its error and leaves focus where it was.
  useEffect(() => {
    if (pending || !resendRequested.current) return;
    resendRequested.current = false;
    // No resend time means the API asked for the check instead of sending.
    if (state.error || state.step === "email" || !state.resendAfterSeconds) {
      return;
    }
    setNotice("New code sent. Check your email.");
    codeRef.current?.querySelector("input")?.focus();
  }, [pending, state.error, state.step, state.resendAfterSeconds]);

  useEffect(() => {
    if (pending) return;
    inFlight.current = false;
    if (!codeSent.current) return;
    codeSent.current = false;
    if (state.error && state.step === "code") {
      setRefused((count) => count + 1);
    }
  }, [pending, state.error, state.step]);

  // React resets an uncontrolled form after its action settles, which would
  // wipe the typed email on a refusal. Passing FormData keeps the values.
  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // The code field submits on its sixth digit; one request at a time.
    if (pending || inFlight.current) return;
    inFlight.current = true;
    const data = new FormData(event.currentTarget);
    codeSent.current = sent;
    if (!sent) check.attachToken(data);
    startTransition(() => {
      formAction(data);
    });
  }

  // A new code for the same address: the email only, so the action sends one.
  function resendCode() {
    if (inFlight.current) return;
    inFlight.current = true;
    const data = new FormData();
    data.set("email", state.email);
    data.set("returnTo", returnTo ?? "");
    data.set(ASK_WHEN_SIGNED_IN, askWhenSignedIn ? "1" : "");
    check.attachToken(data);
    resendRequested.current = true;
    setNotice("");
    startTransition(() => {
      formAction(data);
    });
  }

  const canResend = hydrated && !pending && secondsLeft === 0 && !check.waiting;

  return (
    <AuthColumns
      after={sent ? null : after}
      intro={
        <>
          {identity}
          {steps ? (
            <p className="text-muted-foreground text-body font-bold">
              Step {sent ? 2 : 1} of {steps}
            </p>
          ) : null}
          {state.step === "email" ? intro : <SentHeading step={state.step} />}
        </>
      }
    >
      <form className="space-y-5" onSubmit={submit}>
        <input name="returnTo" type="hidden" value={returnTo ?? ""} />
        <AskWhenSignedInField ask={askWhenSignedIn} />
        {state.error ? (
          <div className={errorBoxClass} role="alert">
            {state.error}
          </div>
        ) : null}

        {state.step === "email" ? (
          <EmailStep
            email={state.email}
            emailRef={emailRef}
            invitedEmail={invitedEmail}
          />
        ) : (
          <SentFields
            codeRef={codeRef}
            email={state.email}
            onChangeEmail={onChangeEmail}
            pending={pending}
            refused={refused}
            step={state.step}
          />
        )}

        {check.active ? (
          <>
            <p className="text-muted-foreground text-body" role="status">
              One more step: confirm you are a person, then ask for the code
              again.
            </p>
            <Turnstile {...check.widget} />
          </>
        ) : null}

        {sent ? null : before}
        {sent || !agreement ? null : <AgreementLine />}
        <button
          className={primaryButtonClass}
          disabled={pending || !hydrated || (!sent && check.waiting)}
          type="submit"
        >
          <span className="min-w-0 wrap-anywhere">
            {continueLabel(pending, sent ? undefined : invitedEmail)}
          </span>
        </button>

        {state.step === "code" ? (
          <CodeActions
            canResend={canResend}
            email={state.email}
            notice={notice}
            onResend={resendCode}
            passwordHref={passwordHref}
            secondsLeft={secondsLeft}
          />
        ) : null}
      </form>
      {sent ? null : options}
    </AuthColumns>
  );
}

/**
 * The Turnstile check for code requests (#959, #3086). It is inert (no widget,
 * never waiting, no token) until the API has asked for it and a site key is
 * configured. A token is single-use, so each request that carries one asks the
 * widget for the next.
 */
function useTurnstileCheck(asked: boolean) {
  const siteKey = env.NEXT_PUBLIC_AUTH_TURNSTILE_SITE_KEY;
  const active = Boolean(siteKey) && asked;
  const [token, setToken] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  return {
    attachToken(data: FormData) {
      if (!(active && token)) return;
      data.set("turnstile_token", token);
      setResetKey((count) => count + 1);
    },
    active,
    waiting: active && !token,
    widget: { onToken: setToken, resetKey, siteKey },
  };
}

/**
 * Seconds left before "Send a new code" is offered. The timer starts when the
 * server reports a code was sent (`resendAfterSeconds`), not when a request
 * begins, because the server's own cooldown starts on its receipt. Each send
 * that finishes restarts it.
 */
function useResendCountdown(
  resendAfterSeconds: number | undefined,
  pending: boolean
): number {
  const [readyAt, setReadyAt] = useState<number | null>(null);
  const [now, setNow] = useState(0);

  useEffect(() => {
    if (!resendAfterSeconds || pending) return;
    const start = Date.now();
    setNow(start);
    setReadyAt(start + resendAfterSeconds * 1000);
  }, [pending, resendAfterSeconds]);

  useEffect(() => {
    if (readyAt === null) return;
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [readyAt]);

  if (readyAt === null) return 0;
  return Math.max(0, Math.ceil((readyAt - now) / 1000));
}
