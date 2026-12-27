"use client";

import { Turnstile } from "@barrelsgd/ui/components/ui/turnstile";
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
import { CodeField } from "@/components/code-field";
import {
  errorBoxClass,
  inputClass,
  labelClass,
  primaryButtonClass,
  secondaryButtonClass,
  textLinkClass,
} from "@/components/form-styles";
import { env } from "@/lib/env";
import { mailLinksFor } from "@/lib/mail-links";
import { useHydrated } from "@/lib/use-hydrated";

interface EmailCodeFormProps {
  /** False when the page shows the one agreement line itself, below both buttons. */
  readonly agreement?: boolean;
  /** Ask who is signing in when a session already exists. */
  readonly askWhenSignedIn?: boolean;
  /** An address to start with (from the newsletter confirmation page). */
  readonly email?: string;
  readonly returnTo: string | null;
}

/**
 * Passwordless sign-in and sign-up in one form: one email, then the 6-digit
 * code. The same code signs a returning person in and creates the account on
 * first use, so nothing here (wording, steps, buttons) depends on whether the
 * address already has an account. Submits through onSubmit and waits for
 * hydration, so the email never travels in a URL. The code step submits itself
 * when the sixth digit is in.
 *
 * "Not you?" remounts the step, so it starts from an empty form,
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
  /** True after "Not you?": move focus to the email field on mount. */
  readonly focusEmail: boolean;
  readonly onChangeEmail: () => void;
}

function EmailCodeStep({
  agreement = true,
  askWhenSignedIn = false,
  email,
  focusEmail,
  onChangeEmail,
  returnTo,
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
    if (!pending) inFlight.current = false;
  }, [pending]);

  // React resets an uncontrolled form after its action settles, which would
  // wipe the typed email on a refusal. Passing FormData keeps the values.
  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // The code field submits on its sixth digit; one request at a time.
    if (pending || inFlight.current) return;
    inFlight.current = true;
    const data = new FormData(event.currentTarget);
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
    if (state.newsletter) data.set("newsletter", "on");
    check.attachToken(data);
    resendRequested.current = true;
    setNotice("");
    startTransition(() => {
      formAction(data);
    });
  }

  const canResend = hydrated && !pending && secondsLeft === 0 && !check.waiting;

  return (
    <form className="space-y-5" onSubmit={submit}>
      <input name="returnTo" type="hidden" value={returnTo ?? ""} />
      <AskWhenSignedInField ask={askWhenSignedIn} />
      {state.error ? (
        <div className={errorBoxClass} role="alert">
          {state.error}
        </div>
      ) : null}

      {sent ? (
        <>
          <input name="email" type="hidden" value={state.email} />
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <span
              className="border-border bg-muted text-foreground max-w-full truncate rounded-full border px-3 py-1 font-medium"
              data-testid="account-chip"
            >
              {state.email}
            </span>
            <button
              className={`${textLinkClass} text-body-sm`}
              disabled={pending}
              onClick={onChangeEmail}
              type="button"
            >
              Not you?
            </button>
          </p>
          <p className="text-muted-foreground text-sm" role="status">
            We sent a 6-digit code to that address. Enter it here, or tap
            Continue in the email on this device. It expires in 10 minutes.
            Check your spam or junk folder if it does not arrive.
          </p>
          <div ref={codeRef}>
            <CodeField
              autoFocus
              id="code"
              label="Email code"
              name="code"
              submitOnComplete={state.step === "code"}
            />
          </div>
          {state.step === "mfa" ? (
            <CodeField
              allowRecovery
              id="totp_code"
              label="Authenticator code"
              name="totp_code"
              submitOnComplete
            />
          ) : null}
        </>
      ) : (
        <div className="space-y-2">
          <label className={labelClass} htmlFor="email">
            Email address
          </label>
          <input
            autoCapitalize="none"
            autoComplete="username webauthn"
            className={inputClass}
            defaultValue={state.email}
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
      )}

      {check.active ? (
        <>
          <p className="text-muted-foreground text-sm" role="status">
            One more step: confirm you are a person, then ask for the code
            again.
          </p>
          <Turnstile {...check.widget} />
        </>
      ) : null}

      {sent ? null : (
        <label
          className="text-body-sm text-foreground flex items-start gap-3"
          htmlFor="newsletter"
        >
          <input
            className="mt-0.5 size-5 shrink-0"
            id="newsletter"
            name="newsletter"
            type="checkbox"
          />
          <span>Send me the Barrels newsletter</span>
        </label>
      )}
      {sent || !agreement ? null : <AgreementLine />}
      <button
        className={primaryButtonClass}
        disabled={pending || !hydrated || (!sent && check.waiting)}
        type="submit"
      >
        {pending ? "Please wait…" : "Continue"}
      </button>

      {sent ? (
        <div className="space-y-3">
          <button
            className={secondaryButtonClass}
            disabled={!canResend}
            onClick={resendCode}
            type="button"
          >
            {secondsLeft > 0
              ? `Send a new code in ${secondsLeft} ${secondsLeft === 1 ? "second" : "seconds"}`
              : "Send a new code"}
          </button>
          <p
            aria-live="polite"
            className="text-body-sm text-muted-foreground text-center"
            role="status"
          >
            {notice}
          </p>
          <p className="grid grid-cols-2 gap-3">
            {mailLinksFor(state.email).map((link) => (
              <a
                className={`${secondaryButtonClass} text-center`}
                href={link.href}
                key={link.label}
                rel="noopener noreferrer"
                target="_blank"
              >
                {link.label}
              </a>
            ))}
          </p>
        </div>
      ) : null}
    </form>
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
