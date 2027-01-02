"use client";

import { authStepUpSession } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useId, useState } from "react";
import { statusOf } from "./superuser-action-error";

const SIX_DIGITS = /^\d{6}$/u;
const WHITESPACE = /\s/gu;

const MALFORMED = "Enter the 6-digit code from your authenticator app.";
const FAILED = "The code could not be checked. Try again.";
const REFUSALS: Readonly<Record<number, string>> = {
  400: "That code is not right or has expired. Check your authenticator app and try again.",
  403: "Your sign-in has not passed two-step verification. Confirm it in account security, then sign in again.",
  422: MALFORMED,
  429: "Too many wrong codes. Wait a few minutes before you try again.",
};

/** Asks for a fresh authenticator code; the API checks it and nothing is kept here. */
export function CodeForm({ onVerified }: { readonly onVerified: () => void }) {
  const inputId = useId();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const raw = new FormData(event.currentTarget).get("code");
    const code = typeof raw === "string" ? raw.replaceAll(WHITESPACE, "") : "";
    if (!SIX_DIGITS.test(code)) {
      setProblem(MALFORMED);
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await authStepUpSession({ body: { code } }).unwrap();
    } catch (error) {
      setProblem(REFUSALS[statusOf(error) ?? 0] ?? FAILED);
      return;
    } finally {
      setBusy(false);
    }
    onVerified();
  }

  return (
    <form
      aria-label="Confirm it's you"
      autoComplete="off"
      className="grid max-w-md gap-2 text-sm"
      method="post"
      noValidate
      onSubmit={onSubmit}
    >
      <label className="grid gap-1" htmlFor={inputId}>
        Authenticator code
        <Input
          autoComplete="off"
          data-no-draft=""
          id={inputId}
          inputMode="numeric"
          name="code"
          required
          type="text"
        />
      </label>
      <Button disabled={busy} type="submit">
        Verify code
      </Button>
      {problem ? <p role="alert">Problem: {problem}</p> : null}
    </form>
  );
}
