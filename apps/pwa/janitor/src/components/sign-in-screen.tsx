"use client";

import { type FormEvent, useRef, useState } from "react";
import { requestEmailCode, verifyEmailCode } from "@/lib/janitor-api";
import { type Problem, problemMessage } from "@/lib/problems";
import type { JanitorSession, Person } from "@/lib/session";

interface SignInScreenProps {
  readonly notice: string | null;
  readonly onSignedIn: (person: Person) => void;
  readonly session: JanitorSession;
}

const FIELD =
  "min-h-11 w-full rounded-lg border border-pwa-rule bg-pwa-background px-3 text-base text-pwa-text";
const BUTTON =
  "min-h-11 w-full rounded-lg bg-pwa-accent px-4 font-semibold text-pwa-on-accent disabled:opacity-60";
const LINK =
  "min-h-11 text-left font-semibold text-pwa-accent underline-offset-2 hover:underline";

/** Sign in with an emailed code. The email and code live in this screen only. */
export function SignInScreen({
  notice,
  onSignedIn,
  session,
}: SignInScreenProps) {
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [sent, setSent] = useState(false);
  const totpField = useRef<HTMLInputElement>(null);

  async function sendCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    const outcome = await requestEmailCode(session, email.trim());
    setBusy(false);
    if (outcome.ok) {
      setSent(true);
      setStep("code");
    } else {
      setProblem(outcome.problem);
    }
  }

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    const outcome = await verifyEmailCode(
      session,
      email.trim(),
      code.trim(),
      totpCode.trim() || undefined
    );
    setBusy(false);
    if (outcome.ok) {
      onSignedIn(outcome.value);
    } else {
      setProblem(outcome.problem);
      if (outcome.problem.kind === "authenticator-needed") {
        totpField.current?.focus();
      }
    }
  }

  return (
    <section aria-labelledby="sign-in-title" className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <h2
          className="text-2xl font-semibold tracking-tight"
          id="sign-in-title"
        >
          Sign in to Janitor
        </h2>
        <p className="text-pwa-muted text-base">
          {step === "email"
            ? "Enter your work email address. We will send a 6-digit code."
            : "Enter the 6-digit code from the email we sent."}
        </p>
      </div>

      {notice ? (
        <p className="bg-pwa-surface rounded-lg p-3 text-base" role="status">
          {notice}
        </p>
      ) : null}

      {problem ? (
        <p
          className="bg-pwa-surface text-pwa-bad rounded-lg p-3 text-base"
          role="alert"
        >
          {problemMessage(problem)}
        </p>
      ) : null}

      {step === "email" ? (
        <form className="flex flex-col gap-4" onSubmit={sendCode}>
          <label className="flex flex-col gap-2 font-semibold">
            Email
            <input
              autoComplete="email"
              className={FIELD}
              inputMode="email"
              name="email"
              onChange={(event) => setEmail(event.target.value)}
              required
              type="email"
              value={email}
            />
          </label>
          <button className={BUTTON} disabled={busy} type="submit">
            {busy ? "Sending…" : "Send code"}
          </button>
        </form>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={signIn}>
          {sent ? (
            <p className="text-pwa-muted text-sm">
              Code sent to {email.trim()}.
            </p>
          ) : null}
          <label className="flex flex-col gap-2 font-semibold">
            Code from the email
            <input
              autoComplete="one-time-code"
              className={`${FIELD} tracking-widest`}
              inputMode="numeric"
              maxLength={6}
              name="code"
              onChange={(event) => setCode(event.target.value)}
              pattern="[0-9]{6}"
              required
              value={code}
            />
          </label>
          <label className="flex flex-col gap-2 font-semibold">
            Authenticator code (only if you use an authenticator app)
            <input
              autoComplete="off"
              className={`${FIELD} tracking-widest`}
              name="totp_code"
              onChange={(event) => setTotpCode(event.target.value)}
              ref={totpField}
              value={totpCode}
            />
          </label>
          <button className={BUTTON} disabled={busy} type="submit">
            {busy ? "Signing in…" : "Sign in"}
          </button>
          <button
            className={LINK}
            onClick={() => {
              setStep("email");
              setCode("");
              setTotpCode("");
              setProblem(null);
            }}
            type="button"
          >
            Use a different email
          </button>
        </form>
      )}
    </section>
  );
}
