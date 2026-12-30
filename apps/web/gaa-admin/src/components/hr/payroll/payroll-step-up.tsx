"use client";

import { authStepUpSession } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { startPasskeyStepUpAction } from "@/app/passkey-step-up-actions";
import type { PasskeyStepUpAction } from "@/lib/passkey-step-up-shared";
import {
  PASSKEY_MESSAGES,
  PASSKEY_PENDING_KEY,
} from "@/lib/passkey-step-up-shared";
import { reportError } from "@/lib/report-error";

const SIX_DIGITS = /^\d{6}$/u;
const WHITESPACE = /\s/gu;

const MESSAGES = {
  malformed: "Enter the 6-digit code from your authenticator app.",
  wrong:
    "That code is not right or has expired. Check your authenticator app and try again.",
  locked: "Too many wrong codes. Wait a few minutes before you try again.",
  signIn:
    "Your sign-in has not passed two-step verification. Confirm it in account security, then sign in again.",
  failed: "The code could not be checked. Try again.",
} as const;

function statusOf(error: unknown): number | undefined {
  return error && typeof error === "object" && "status" in error
    ? (error.status as number | undefined)
    : undefined;
}

function problemFor(error: unknown): string {
  const status = statusOf(error);
  if (status === 400) return MESSAGES.wrong;
  if (status === 422) return MESSAGES.malformed;
  if (status === 429) return MESSAGES.locked;
  if (status === 403) return MESSAGES.signIn;
  reportError(error, "hr-payroll-step-up");
  return MESSAGES.failed;
}

/**
 * Asked when a payroll read was refused with `step_up_required` (#3934): the
 * whole organisation's pay needs a fresh authenticator code. The code is checked
 * by the API (`POST /auth/sessions/me/step-up`); nothing is stored here. After
 * it, the screen reads again (`router.refresh`) or `onVerified` runs, and the
 * refused action is never repeated for the person.
 */
export function PayrollStepUpForm({
  action = "view_pay",
  offerPasskey = true,
  onVerified,
}: {
  /** What a passkey approves: pay reads by default; the retry prompt says `other_admin`. */
  action?: PasskeyStepUpAction;
  /** False where only superusers are asked: the API takes no passkey from them. */
  offerPasskey?: boolean;
  onVerified?: () => void;
}) {
  const router = useRouter();
  const inputId = useId();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);

  async function startPasskey() {
    setPasskeyBusy(true);
    setProblem(null);
    // The return redeems the request once, and only if this browser sent it.
    const back = `${window.location.pathname}${window.location.search}`;
    window.sessionStorage.setItem(PASSKEY_PENDING_KEY, back);
    try {
      const started = await startPasskeyStepUpAction(action);
      if (started.outcome === "redirect") {
        window.location.assign(started.url);
        return;
      }
      window.sessionStorage.removeItem(PASSKEY_PENDING_KEY);
      setProblem(PASSKEY_MESSAGES[started.outcome]);
    } catch (error) {
      window.sessionStorage.removeItem(PASSKEY_PENDING_KEY);
      reportError(error, "gaa-admin-passkey-step-up");
      setProblem(PASSKEY_MESSAGES.failed);
    }
    setPasskeyBusy(false);
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const raw = new FormData(event.currentTarget).get("code");
    const code = typeof raw === "string" ? raw.replaceAll(WHITESPACE, "") : "";
    if (!SIX_DIGITS.test(code)) {
      setProblem(MESSAGES.malformed);
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await authStepUpSession({ body: { code } }).unwrap();
      setDone(true);
      onVerified?.();
      router.refresh();
    } catch (error) {
      setProblem(problemFor(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      aria-label="Confirm it's you"
      className="grid max-w-md gap-2 text-sm"
      method="post"
      onSubmit={onSubmit}
    >
      <label className="grid gap-1" htmlFor={inputId}>
        Authenticator code
        <Input
          autoComplete="one-time-code"
          id={inputId}
          inputMode="numeric"
          name="code"
          required
          type="text"
        />
      </label>
      <Button disabled={busy} size="sm" type="submit">
        Verify code
      </Button>
      {offerPasskey ? (
        <Button
          disabled={passkeyBusy}
          onClick={startPasskey}
          size="sm"
          type="button"
          variant="outline"
        >
          Use your passkey
        </Button>
      ) : null}
      {done ? <p role="status">Verified. Try again.</p> : null}
      {problem ? <p role="alert">Problem: {problem}</p> : null}
    </form>
  );
}
